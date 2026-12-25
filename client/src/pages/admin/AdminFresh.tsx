// =============================================================================
// AdminFresh: CropBid's own list, its prices, and each morning's round
// =============================================================================
// Two jobs on one page (server: fresh.service.ts).
//
// THE ROUND is one morning: what to buy at the mandi, and who it goes to. It
// holds the orders PAID for on the day before, so tomorrow's list grows until
// midnight and is final after it.
//
// PRICES is the whole Fresh list with a box beside each item. Nothing is on
// sale until it has a price and is switched on, and a price stays until it is
// changed. That day's mandi rate is beside the box where a mandi reported one,
// as something to price against, never as the price.
//
// EACH CITY IS ITS OWN ROUND, with its own prices and daily limits, because a
// Wardha bag is not packed into a Nagpur van. A new city starts with nothing
// priced, so its page offers to copy another's prices in to check and save.
// =============================================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { formatWeight } from '../../utils/units';
import api from '../../lib/axios';
import { cropImageFor } from '../../utils/cropImages';
import { routeUrl, type Spot } from '../../utils/doorSpot';

type Category = 'veg' | 'fruits' | 'dairy';
const CATEGORY: Record<Category, string> = { veg: 'Vegetables', fruits: 'Fruits', dairy: 'Dairy' };

interface Item {
  key: string;
  name: string;
  category: Category;
  emoji: string;
  /** Milk: sold and shown by the litre, held as one kilo a litre. */
  liquid: boolean;
  pricePerKg: number | null;
  on: boolean;
  dailyKg: number;
  orderedTodayKg: number;
  image: string | null;
  mandi: { perKg: number; mandis: number; state: string | null; date: string } | null;
}

interface RunOrder {
  id: string;
  ref: string;
  transactionId: string | null;
  deliverOn: string;
  name: string;
  phone: string | null;
  address: string | null;
  /** The door itself, when the shopper saved it (utils/doorSpot). */
  spot: Spot | null;
  total: number;
  stage: 'TO_PACK' | 'ON_THE_WAY' | 'DELIVERED';
  items: { name: string; kg: number; liquid: boolean }[];
}

interface Run {
  deliverOn: string;
  closed: boolean;
  buy: { key: string; name: string; category: Category; kg: number; liquid: boolean }[];
  orders: RunOrder[];
  late: RunOrder[];
  notPaid: number;
}

const STAGE = {
  TO_PACK: { label: 'To pack', color: 'var(--cb-ember, #b4552d)' },
  ON_THE_WAY: { label: 'On the way', color: 'var(--cb-ink-2)' },
  DELIVERED: { label: 'Delivered', color: 'var(--cb-ink-3)' },
} as const;

const errorText = (err: any, fallback: string) => err?.response?.data?.message || fallback;
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
// India's day, whatever the computer is set to.
const istDay = (at: Date) => new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const shift = (day: string, by: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const dayText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

// Until noon the round in hand is this morning's; after that it is the next.
function currentRound(now = new Date()): string {
  const istHour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return istHour < 12 ? istDay(now) : shift(istDay(now), 1);
}

export function AdminFresh() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'prices' ? 'prices' : 'round';
  // A price typed and not saved would be lost by looking at the round.
  const [unsaved, setUnsaved] = useState(0);
  const [cities, setCities] = useState<string[]>([]);
  const [citiesFailed, setCitiesFailed] = useState(false);
  // A link naming no city, or one we do not serve, opens the first.
  const city = cities.find((c) => c.toLowerCase() === params.get('city')?.toLowerCase()) ?? cities[0] ?? null;

  function loadCities() {
    api.get<{ city: string }[]>('/browse/cities')
      .then(({ data }) => { setCities(data.map((c) => c.city)); setCitiesFailed(false); })
      .catch(() => setCitiesFailed(true));
  }
  useEffect(loadCities, []);

  function open(next: 'round' | 'prices', nextCity = city) {
    if (next === view && nextCity === city) return;
    if (unsaved > 0 && !window.confirm(`${unsaved} ${unsaved === 1 ? 'change is' : 'changes are'} not saved. Leave them?`)) return;
    setUnsaved(0);
    setParams({ ...(next === 'prices' && { view: 'prices' }), ...(nextCity && { city: nextCity }) });
  }

  return (
    <DashboardLayout>
      <div className="cb-section-head">
        <div>
          <div className="cb-page-eyebrow">Fresh</div>
          <h1 className="cb-page-title" style={{ marginTop: 12 }}>
            Ordered by midnight,<br />
            <span className="cb-italic">at the door by morning.</span>
          </h1>
          <p className="cb-small" style={{ marginTop: 10, maxWidth: 640, color: 'var(--cb-ink-2)' }}>
            What CropBid sells itself. Shoppers see an item once it has a price and is switched on.
          </p>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'center', marginBottom: 20 }}>
      <div role="tablist" style={{ display: 'flex', gap: 8 }}>
        {([['round', 'Orders to deliver'], ['prices', 'Items and prices']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id}
            className={`cb-btn ${view === id ? 'cb-btn-primary' : 'cb-btn-ghost'}`} onClick={() => open(id)}>
            {label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="City" style={{ display: 'flex', gap: 8 }}>
        {cities.map((c) => (
          <button key={c} type="button" aria-pressed={c === city} className={`cb-pill ${c === city ? 'active' : ''}`} onClick={() => open(view, c)}>
            {c}
          </button>
        ))}
      </div>
      </div>

      {/* Keyed by city: one city's typed prices must not carry into another's. */}
      {citiesFailed ? (
        <Empty>The cities could not be loaded. <button type="button" className="cb-btn cb-btn-link" onClick={loadCities}>Try again</button></Empty>
      ) : !city ? <Empty>Loading…</Empty>
        : view === 'prices' ? <Prices key={city} city={city} others={cities.filter((c) => c !== city)} onUnsaved={setUnsaved} />
          : <Round key={city} city={city} askedDay={params.get('day')} />}
    </DashboardLayout>
  );
}

// =============================================================================
// Orders to deliver
// =============================================================================
function Round({ city, askedDay }: { city: string; askedDay: string | null }) {
  const [day, setDay] = useState(() => (askedDay && /^\d{4}-\d{2}-\d{2}$/.test(askedDay) ? askedDay : currentRound()));
  const [run, setRun] = useState<Run | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  async function load(d: string) {
    const mine = ++latest.current;
    try {
      const { data } = await api.get('/admin/fresh/run', { params: { day: d, city } });
      if (mine !== latest.current) return;
      setRun(data);
      setFailed(false);
    } catch {
      if (mine === latest.current) setFailed(true);
    }
  }
  // Another day's orders must not sit under this day's heading while it loads.
  useEffect(() => { setRun(null); setFailed(false); load(day); }, [day]);

  async function move(orders: RunOrder[], to: 'IN_TRANSIT' | 'DELIVERED') {
    if (busy || orders.length === 0) return;
    if (orders.length > 1 && !window.confirm(
      `Mark ${orders.length} orders as ${to === 'DELIVERED' ? 'delivered' : 'on the way'}? Each shopper is told.`,
    )) return;
    setBusy(true);
    try {
      const { data } = await api.post('/admin/fresh/run/move', { orderIds: orders.map((o) => o.id), to });
      if (data.moved.length > 0) {
        toast.success(`${data.moved.length} ${data.moved.length === 1 ? 'order' : 'orders'} marked ${to === 'DELIVERED' ? 'delivered' : 'on the way'}`);
      }
      for (const r of data.refused) toast.error(`#${r.ref}: ${r.reason}`);
    } catch (err) {
      toast.error(errorText(err, 'Could not update the orders'));
    } finally {
      await load(day);
      setBusy(false);
    }
  }

  const toPack = run?.orders.filter((o) => o.stage === 'TO_PACK') ?? [];
  const onTheWay = run?.orders.filter((o) => o.stage === 'ON_THE_WAY') ?? [];
  const total = run?.orders.reduce((s, o) => s + o.total, 0) ?? 0;

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 16 }}>
        <button type="button" className="cb-btn cb-btn-ghost" aria-label="Day before" onClick={() => setDay(shift(day, -1))}>←</button>
        <div>
          <div style={{ fontWeight: 600 }}>{dayText(day)}, morning</div>
          <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>{city}: everything paid for on {dayText(shift(day, -1))}</div>
        </div>
        <button type="button" className="cb-btn cb-btn-ghost" aria-label="Day after" onClick={() => setDay(shift(day, 1))}>→</button>
        {day !== currentRound() && (
          <button type="button" className="cb-btn cb-btn-link" onClick={() => setDay(currentRound())}>Next round</button>
        )}
      </div>

      {failed ? (
        <Empty>This round could not be loaded. <button type="button" className="cb-btn cb-btn-link" onClick={() => load(day)}>Try again</button></Empty>
      ) : !run ? (
        <Empty>Loading…</Empty>
      ) : (
        <>
          {run.late.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <h2 className="cb-small" style={{ fontWeight: 600, margin: '0 0 8px', color: STAGE.TO_PACK.color }}>
                Not delivered from an earlier round
              </h2>
              <Orders orders={run.late} busy={busy} onMove={move} showDay />
            </section>
          )}

          <section className="cb-card" style={{ padding: 20, marginBottom: 24 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, marginBottom: run.buy.length ? 14 : 0 }}>
              <div>
                <h2 className="cb-small" style={{ fontWeight: 600, margin: 0 }}>To buy at the mandi</h2>
                <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)', marginTop: 2 }}>
                  {run.buy.length === 0
                    ? (run.closed ? 'Nobody had paid for anything by midnight.' : 'Nobody has paid for anything yet. Orders are open until midnight.')
                    : run.closed ? 'Final. Orders closed at midnight.' : 'Not final: orders are open until midnight.'}
                </div>
              </div>
              {run.orders.length > 0 && (
                <div className="cb-mono cb-small">
                  {run.orders.length} {run.orders.length === 1 ? 'order' : 'orders'} · {rupees(total)}
                </div>
              )}
            </div>
            {(Object.keys(CATEGORY) as Category[]).map((c) => {
              const rows = run.buy.filter((b) => b.category === c);
              return rows.length === 0 ? null : (
                <div key={c} style={{ marginTop: 10 }}>
                  <div className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)', marginBottom: 6 }}>{CATEGORY[c].toUpperCase()}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '4px 24px' }}>
                    {rows.map((b) => (
                      <div key={b.key} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid var(--cb-line)', padding: '6px 0' }}>
                        <span>{b.name}</span>
                        <strong className="cb-mono">{formatWeight(b.kg, b.liquid)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {run.notPaid > 0 && (
              <p className="cb-tiny" style={{ margin: '14px 0 0', color: 'var(--cb-ink-3)' }}>
                {run.notPaid} more {run.notPaid === 1 ? 'order was' : 'orders were'} placed but not paid for, so {run.notPaid === 1 ? 'it is' : 'they are'} not
                counted. If one is paid later, it joins the next round.
              </p>
            )}
          </section>

          {run.orders.length > 0 && (
            <section>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 10 }}>
                <h2 className="cb-small" style={{ fontWeight: 600, margin: 0 }}>Who gets it</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  {toPack.length > 1 && (
                    <button type="button" className="cb-btn cb-btn-ghost" disabled={busy} onClick={() => move(toPack, 'IN_TRANSIT')}>
                      All {toPack.length} on the way
                    </button>
                  )}
                  {toPack.length === 0 && onTheWay.length > 1 && (
                    <button type="button" className="cb-btn cb-btn-ghost" disabled={busy} onClick={() => move(onTheWay, 'DELIVERED')}>
                      All {onTheWay.length} delivered
                    </button>
                  )}
                </div>
              </div>
              <Orders orders={run.orders} busy={busy} onMove={move} />
            </section>
          )}
        </>
      )}
    </>
  );
}

function Orders({ orders, busy, onMove, showDay }: {
  orders: RunOrder[];
  busy: boolean;
  onMove: (orders: RunOrder[], to: 'IN_TRANSIT' | 'DELIVERED') => void;
  showDay?: boolean;
}) {
  return (
    <div className="cb-card" style={{ padding: 0 }}>
      {orders.map((o, n) => (
        <div key={o.id} style={{
          display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between', padding: '16px 20px',
          borderBottom: n === orders.length - 1 ? 'none' : '1px solid var(--cb-line)',
          opacity: o.stage === 'DELIVERED' ? 0.6 : 1,
        }}>
          <div style={{ flex: '1 1 300px', minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>
              {o.name}{' '}
              {o.phone && <a className="cb-mono cb-small" href={`tel:${o.phone}`} style={{ fontWeight: 400, marginLeft: 6 }}>{o.phone}</a>}
            </div>
            <div className="cb-small" style={{ color: 'var(--cb-ink-2)', marginTop: 2 }}>{o.address ?? 'No address on this order'}</div>
            <div className="cb-small" style={{ marginTop: 6 }}>
              {o.spot
                ? <a className="cb-btn cb-btn-ghost cb-btn-sm" href={routeUrl(o.spot)} target="_blank" rel="noreferrer">Open in Google Maps</a>
                : <span style={{ color: 'var(--cb-ember, #b4552d)' }}>No exact spot saved: go by the address, or call</span>}
            </div>
            <div className="cb-small" style={{ marginTop: 8 }}>
              {o.items.map((i) => `${i.name} ${formatWeight(i.kg, i.liquid)}`).join(', ')}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
            <div className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>
              {showDay ? `${dayText(o.deliverOn)} · ` : ''}#{o.ref} · {rupees(o.total)}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="cb-small" style={{ color: STAGE[o.stage].color, fontWeight: 500 }}>{STAGE[o.stage].label}</span>
              {o.stage === 'TO_PACK' && (
                <button type="button" className="cb-btn cb-btn-ghost" disabled={busy} onClick={() => onMove([o], 'IN_TRANSIT')}>On the way</button>
              )}
              {o.stage === 'ON_THE_WAY' && (
                <button type="button" className="cb-btn cb-btn-primary" disabled={busy} onClick={() => onMove([o], 'DELIVERED')}>Delivered</button>
              )}
              {o.stage === 'TO_PACK' && o.transactionId && (
                <a className="cb-btn cb-btn-link" href={`/transactions/${o.transactionId}`}>Cancel…</a>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// =============================================================================
// Items and prices
// =============================================================================
// What is typed stays text until it is saved, so a half-typed "2." is not
// turned into 2 under the cursor.
interface Draft { price: string; dailyKg: string; on: boolean }
const draftOf = (i: Item): Draft => ({ price: i.pricePerKg == null ? '' : String(i.pricePerKg), dailyKg: String(i.dailyKg), on: i.on });

function Prices({ city, others, onUnsaved }: { city: string; others: string[]; onUnsaved: (n: number) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState(false);
  const [photoFor, setPhotoFor] = useState<string | null>(null);

  async function load() {
    try {
      const { data } = await api.get('/admin/fresh/items', { params: { city } });
      setItems(data.items);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  useEffect(() => { load(); }, []);

  const changed = useMemo(() => (items ?? []).filter((i) => {
    const d = drafts[i.key];
    const now = draftOf(i);
    return d && (d.price.trim() !== now.price || d.dailyKg.trim() !== now.dailyKg || d.on !== now.on);
  }), [items, drafts]);
  useEffect(() => { onUnsaved(changed.length); }, [changed.length, onUnsaved]);

  // Closing the tab on typed prices asks first.
  useEffect(() => {
    if (changed.length === 0) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [changed.length]);

  function edit(i: Item, patch: Partial<Draft>) {
    setDrafts((prev) => ({ ...prev, [i.key]: { ...(prev[i.key] ?? draftOf(i)), ...patch } }));
  }

  // Typing the first price is how an item goes on sale, so it switches on by
  // itself; clearing the price takes it off, because it cannot be sold for nothing.
  function typePrice(i: Item, price: string) {
    const was = drafts[i.key] ?? draftOf(i);
    edit(i, { price, on: price.trim() === '' ? false : was.price.trim() === '' ? true : was.on });
  }

  async function save() {
    const rows = [];
    for (const i of changed) {
      const d = drafts[i.key];
      const price = d.price.trim() === '' ? null : Number(d.price);
      const dailyKg = Number(d.dailyKg);
      if (price !== null && !(price > 0)) return void toast.error(`${i.name}: type the price as a number`);
      if (!(dailyKg > 0)) return void toast.error(`${i.name}: type the daily limit as a number`);
      rows.push({ key: i.key, pricePerKg: price, dailyKg, on: d.on });
    }
    setSaving(true);
    try {
      const { data } = await api.put('/admin/fresh/items', { items: rows, city });
      setItems(data.items);
      setDrafts({});
      toast.success(`Saved ${rows.length} ${rows.length === 1 ? 'item' : 'items'} for ${city}`);
    } catch (err) {
      toast.error(errorText(err, 'Could not save'));
    } finally {
      setSaving(false);
    }
  }

  // Another city's prices, typed in here for checking. Nothing goes on sale
  // until Save is pressed.
  async function copyFrom(other: string) {
    try {
      const { data } = await api.get<{ items: Item[] }>('/admin/fresh/items', { params: { city: other } });
      const priced = data.items.filter((i) => i.pricePerKg != null);
      if (priced.length === 0) return void toast.error(`Nothing is priced in ${other} yet`);
      setDrafts((prev) => ({ ...prev, ...Object.fromEntries(priced.map((i) => [i.key, draftOf(i)])) }));
      toast.success(`${priced.length} prices copied from ${other}. Check them, then save.`);
    } catch (err) {
      toast.error(errorText(err, `Could not read ${other}'s prices`));
    }
  }

  async function addPhoto(i: Item, file: File | undefined) {
    if (!file) return;
    setPhotoFor(i.key);
    try {
      const body = new FormData();
      body.append('images', file);
      const { data } = await api.post(`/admin/fresh/items/${i.key}/photo`, body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setItems((prev) => prev?.map((x) => (x.key === i.key ? { ...x, image: data.image } : x)) ?? prev);
      toast.success(`${i.name}: photo added`);
    } catch (err) {
      toast.error(errorText(err, 'Could not add the photo'));
    } finally {
      setPhotoFor(null);
    }
  }

  if (failed) return <Empty>The list could not be loaded. <button type="button" className="cb-btn cb-btn-link" onClick={load}>Try again</button></Empty>;
  if (!items) return <Empty>Loading…</Empty>;

  const onSale = items.filter((i) => i.on).length;

  return (
    <>
      <p className="cb-small" style={{ margin: '0 0 16px', color: 'var(--cb-ink-2)' }}>
        <strong>{onSale}</strong> of {items.length} on sale. Prices are per kilo (per litre for milk) and stay until you change them.
        The daily limit is the most CropBid takes in one day; it starts again at midnight.
        These are for <strong>{city}</strong> only.
      </p>
      {others.length > 0 && (
        <div style={{ display: 'flex', gap: 8, margin: '0 0 16px' }}>
          {others.map((o) => (
            <button key={o} type="button" className="cb-btn cb-btn-ghost cb-btn-sm" disabled={saving} onClick={() => copyFrom(o)}>
              Copy prices from {o}
            </button>
          ))}
        </div>
      )}

      {(Object.keys(CATEGORY) as Category[]).map((c) => (
        <section key={c} style={{ marginBottom: 24 }}>
          <h2 className="cb-small" style={{ fontWeight: 600, margin: '0 0 8px' }}>{CATEGORY[c]}</h2>
          <div className="cb-card" style={{ padding: 0 }}>
            {items.filter((i) => i.category === c).map((i, n, all) => {
              const d = drafts[i.key] ?? draftOf(i);
              const photo = i.image ?? cropImageFor(i.name);
              return (
                <div key={i.key} style={{
                  display: 'flex', flexWrap: 'wrap', gap: '10px 16px', alignItems: 'center', padding: '12px 20px',
                  borderBottom: n === all.length - 1 ? 'none' : '1px solid var(--cb-line)',
                }}>
                  <label title={i.pricePerKg == null ? 'Save a price first, then add a photo' : 'Change the photo'}
                    style={{
                      width: 44, height: 44, borderRadius: 8, overflow: 'hidden', display: 'grid', placeItems: 'center', fontSize: 22,
                      background: 'var(--cb-line)', cursor: i.pricePerKg == null ? 'default' : 'pointer', opacity: photoFor === i.key ? 0.4 : 1,
                    }}>
                    {photo ? <img src={photo} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : i.emoji}
                    <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden aria-label={`Photo of ${i.name}`}
                      disabled={i.pricePerKg == null || photoFor !== null}
                      onChange={(e) => { addPhoto(i, e.target.files?.[0]); e.target.value = ''; }} />
                  </label>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>{i.name}</div>
                    <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>
                      {i.mandi
                        ? `Mandi ${rupees(i.mandi.perKg)}/${i.liquid ? 'litre' : 'kg'} · ${i.mandi.mandis} ${i.mandi.mandis === 1 ? 'mandi' : 'mandis'} in ${i.mandi.state ?? 'India'}, ${dayText(i.mandi.date).replace(/^\w+,? /, '')}`
                        : 'No mandi rate'}
                      {i.orderedTodayKg > 0 && ` · ${formatWeight(i.orderedTodayKg, i.liquid)} ordered today`}
                    </div>
                  </div>
                  <label className="cb-tiny" style={{ display: 'grid', gap: 2, color: 'var(--cb-ink-3)' }}>
                    ₹ per {i.liquid ? 'litre' : 'kg'}
                    <input className="cb-input" style={{ width: 92 }} inputMode="decimal" value={d.price} disabled={saving}
                      aria-label={`${i.name}: price per ${i.liquid ? 'litre' : 'kilo'}`} onChange={(e) => typePrice(i, e.target.value)} />
                  </label>
                  <label className="cb-tiny" style={{ display: 'grid', gap: 2, color: 'var(--cb-ink-3)' }}>
                    Most a day, {i.liquid ? 'litres' : 'kg'}
                    <input className="cb-input" style={{ width: 92 }} inputMode="decimal" value={d.dailyKg} disabled={saving}
                      aria-label={`${i.name}: most in one day, in ${i.liquid ? 'litres' : 'kilos'}`} onChange={(e) => edit(i, { dailyKg: e.target.value })} />
                  </label>
                  <label className="cb-small" style={{ display: 'flex', gap: 6, alignItems: 'center', width: 90 }}>
                    <input type="checkbox" checked={d.on} disabled={saving || d.price.trim() === ''}
                      onChange={(e) => edit(i, { on: e.target.checked })} />
                    {d.on ? 'On sale' : 'Off'}
                  </label>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {changed.length > 0 && (
        <div className="cb-card" style={{
          position: 'sticky', bottom: 16, zIndex: 5, padding: '12px 20px', display: 'flex', flexWrap: 'wrap', gap: 12,
          justifyContent: 'space-between', alignItems: 'center', boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
        }}>
          <span className="cb-small">{changed.length} {changed.length === 1 ? 'item' : 'items'} changed, not saved yet</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="cb-btn cb-btn-link" disabled={saving} onClick={() => setDrafts({})}>Undo</button>
            <button type="button" className="cb-btn cb-btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save prices'}</button>
          </span>
        </div>
      )}
    </>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="cb-card" style={{ padding: 40, textAlign: 'center' }}><span className="cb-tiny">{children}</span></div>;
}
