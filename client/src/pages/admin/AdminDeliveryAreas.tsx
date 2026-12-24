// =============================================================================
// AdminDeliveryAreas: the PIN codes CropBid delivers to
// =============================================================================
// One list for each city (server: deliveryArea.service.ts). The app's and the
// website's "do we deliver to you?", both checkouts and every household order
// read it, so a change here counts from the next order on.
//
// The cities themselves are not added here: our terms and public pages name
// them, so a new city is a change to those as well.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import api from '../../lib/axios';
import { ConfirmButton } from './ConfirmButton';
import { LoadFailed } from './LoadFailed';

interface Place {
  city: string;
  state: string;
  pins: { pin: string; area: string }[];
}

const errorText = (err: any, fallback: string) => err?.response?.data?.message || fallback;
const count = (n: number) => `${n} PIN ${n === 1 ? 'code' : 'codes'}`;

/** "440010, 440012" or one to a line, as separate codes, repeats dropped. */
const split = (typed: string) => [...new Set(typed.split(/[\s,;]+/).filter(Boolean))];

export function AdminDeliveryAreas() {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [city, setCity] = useState('');
  const [typed, setTyped] = useState('');
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState(false);
  // One change at a time: each answer is the whole list, and two in flight
  // could land in the wrong order.
  const working = useRef(false);

  function load() {
    setFailed(false);
    api.get<{ places: Place[] }>('/admin/delivery-areas')
      .then(({ data }) => { setPlaces(data.places); setCity((c) => c || (data.places[0]?.city ?? '')); })
      .catch(() => setFailed(true));
  }
  useEffect(load, []);

  async function change(run: () => Promise<void>, fallback: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await run();
    } catch (err) {
      toast.error(errorText(err, fallback));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const pins = split(typed);

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (pins.length === 0) return;
    void change(async () => {
      const { data } = await api.post<{ added: number; places: Place[] }>('/admin/delivery-areas', {
        city, pins, ...(area.trim() && { area: area.trim() }),
      });
      setPlaces(data.places);
      setTyped('');
      setArea('');
      toast.success(data.added > 0
        ? `CropBid now delivers to ${pins.length === 1 ? pins[0] : `${data.added} more PIN ${data.added === 1 ? 'code' : 'codes'}`} in ${city}`
        : `Already on ${city}'s list`);
    }, 'Could not add that');
  }

  function remove(pin: string) {
    void change(async () => {
      const { data } = await api.delete<{ places: Place[] }>(`/admin/delivery-areas/${pin}`);
      setPlaces(data.places);
      toast.success(`${pin} taken off. New orders there are refused.`);
    }, 'Could not take that off');
  }

  return (
    <DashboardLayout>
      <div className="cb-section-head">
        <div>
          <div className="cb-page-eyebrow">Delivery areas</div>
          <h1 className="cb-page-title" style={{ marginTop: 12 }}>
            Where we deliver,<br />
            <span className="cb-italic">by PIN code.</span>
          </h1>
          <p className="cb-small" style={{ marginTop: 10, maxWidth: 640, color: 'var(--cb-ink-2)' }}>
            Households can order only to a PIN code on this list. A change counts straight away, in the app
            and on the website. Orders already placed are not touched.
          </p>
        </div>
      </div>

      {failed && !places ? <LoadFailed what="the delivery areas" onRetry={load} /> : !places ? (
        <div className="cb-card cb-tiny" style={{ padding: 40, textAlign: 'center' }}>Loading…</div>
      ) : (
        <>
          <form onSubmit={add} className="cb-card" style={{ padding: 20, marginBottom: 20, display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="cb-small">City</span>
              <select className="cb-input" value={city} onChange={(e) => setCity(e.target.value)}>
                {places.map((p) => <option key={p.city} value={p.city}>{p.city}</option>)}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px' }}>
              <span className="cb-small">PIN code, or several with commas</span>
              <input className="cb-input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="441001" autoComplete="off" />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px' }}>
              <span className="cb-small">Area name (optional, only you see it)</span>
              <input className="cb-input" value={area} onChange={(e) => setArea(e.target.value)} maxLength={120} placeholder="Kamptee" autoComplete="off" />
            </label>
            <button type="submit" className="cb-btn cb-btn-primary" disabled={busy || pins.length === 0}>
              {busy ? 'Saving…' : pins.length > 1 ? `Add ${count(pins.length)}` : 'Add PIN code'}
            </button>
          </form>

          <div className="cb-cols-2" style={{ gap: 20, alignItems: 'start' }}>
            {places.map((p) => (
              <section key={p.city} className="cb-card" style={{ padding: 0 }} aria-label={p.city}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '16px 20px', borderBottom: '1px solid var(--cb-line)' }}>
                  <h2 style={{ fontSize: 17, fontWeight: 600, margin: 0 }}>{p.city}</h2>
                  <span className="cb-tiny">{count(p.pins.length)}</span>
                </div>
                {p.pins.length === 0 ? (
                  <p className="cb-small" style={{ margin: 0, padding: 20, color: 'var(--cb-ember)' }}>
                    Nobody in {p.city} can order until a PIN code is added.
                  </p>
                ) : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {p.pins.map((r, i) => (
                      <li key={r.pin} style={{ display: 'flex', alignItems: 'baseline', gap: 14, padding: '10px 20px', borderTop: i === 0 ? 'none' : '1px solid var(--cb-line)' }}>
                        <span className="cb-mono" style={{ fontSize: 14 }}>{r.pin}</span>
                        <span className="cb-small" style={{ flex: 1, minWidth: 0, color: 'var(--cb-ink-2)' }}>{r.area || 'No area name'}</span>
                        <ConfirmButton label="Remove"
                          confirmLabel={p.pins.length === 1 ? `Nobody in ${p.city} could order. Remove?` : 'Stop delivering there?'}
                          disabled={busy} onConfirm={() => remove(r.pin)} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        </>
      )}
    </DashboardLayout>
  );
}
