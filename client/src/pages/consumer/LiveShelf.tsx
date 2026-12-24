// =============================================================================
// LiveShelf — the shop, and the only produce the storefront ever shows
// =============================================================================
// This IS the marketplace on "/" now. It used to sit behind a signed-in
// CONSUMER account while the homepage showed a hand-written catalogue of demo
// lots to everyone else — cards carrying a village, a grade, a bid count and a
// live dot, none of it real. Visitors read them as farmers' listings, because
// nothing on a card said otherwise. So the catalogue is gone and this took its
// place for every viewer: what is on the shelf is what a farmer has actually
// opened for sale, and an empty shelf says so plainly.
//
// THE SHELF IS LOCAL FOR SHOPPERS, AND THAT IS THE POINT
// A 2 kg order cannot be trucked across a state. Nashik and Nagpur are both in
// Maharashtra and 600 km apart, so a state-level filter would happily show a
// Nagpur household a Nashik farm and the delivery would simply never happen.
// A shopper's shelf is therefore filtered to one city and to direct-sale lots,
// and a shopper with no city set is asked for one before they see any produce —
// an order they cannot receive is worse than an empty shop.
//
// Guests count as shoppers here: a stranger landing on the homepage is being
// offered a household pack, so they get the same local shelf and the same
// question. Farmers, buyers and admins are not — they deal in lots that move by
// the tonne, where freight across a state is ordinary, so they see the whole
// open market nationwide and are never asked for a delivery city.
//
// WHERE THE CITY LIVES depends on who is asking. A signed-in shopper's city is
// account state (User.location), so it also becomes their checkout default. A
// guest has no account to write to, so their choice is kept in localStorage —
// enough to browse, and it carries over if they sign up.
//
// TWO SECTIONS FOR A HOUSEHOLD, as in the app: FRESH, CropBid's own list, bought
// at the mandi tonight and at the door by morning (FreshSection), and LOCAL
// SHOPS, each its own counter, the same day. With no shop on board yet that
// section says so rather than disappearing. A search crosses both.
//
// ADDING HAPPENS ON THE CARD. The shelf is where a basket gets filled, so ADD
// puts the lot straight in the cart and then turns into the quantity control
// for it. Making the shopper open a product page to add each of six items
// would be six page loads to buy a week's vegetables.
// =============================================================================

import { useState, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useCart } from '../../context/CartContext';
import { useAuthModal } from '../../context/AuthModalContext';
import { formatCurrency } from '../../utils/currency';
import { formatWeight, pricePerKg, toKg } from '../../utils/units';
import { SELLER_TYPE_LABEL, sellerDisplayName, shopTypeLabel } from '../../utils/partner';
import { LANES, laneFor, laneMeta } from '../../utils/delivery';
import { orderableFresh } from '../../utils/fresh';
import { msUntilCutoff } from '../../utils/freshWindow';
import { cropImageFor } from '../../utils/cropImages';
import { loadGuestCity, saveGuestCity } from '../../utils/retailCity';
import { cityForPin, pinDigits, whereAmI, type RetailCity, type Whereabouts } from '../../utils/deliveryArea';
import { Skeleton } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { FreshCard, FreshClock, FreshList } from './FreshSection';
import { QuantityStepper } from './QuantityStepper';
import api from '../../lib/axios';
import toast from 'react-hot-toast';
import type { ReactNode } from 'react';
import type { Listing, RetailShop } from '../../types';

// Server caps `limit` at 50 (browse.service), so asking for more is pointless.
const SHELF_LIMIT = 50;


// Where a card goes depends on who clicked it. Only a CONSUMER can open the
// retail product page — /shop/:id is role-gated — so sending anyone else there
// means ProtectedRoute silently bounces them off their own homepage. A farmer
// or buyer gets the shared listing detail, which is built for them, and a guest
// is asked to join, which is the point of showing them a shelf at all.
function listingHref(listing: Listing, role?: string): string {
  if (role === 'CONSUMER') return `/shop/${listing.id}`;
  if (role) return `/listings/${listing.id}`;
  return '/signup';
}

export function ShelfCard({ listing, role, shopping }: { listing: Listing; role?: string; shopping: boolean }) {
  const { quantityOf, add, setQuantity, remove } = useCart();
  const image = listing.images[0] || cropImageFor(listing.cropName);
  // Who is selling it. A search result crossing several shops is unreadable
  // without this, and "Nashik" tells a shopper already in Nashik nothing.
  const shopName = sellerDisplayName(listing.farmer);
  // When it can actually arrive, which follows from who is selling it.
  const lotLane = laneMeta(listing.farmer?.sellerType);
  // Shelf prices and stock are per kilogram, whatever the farmer sells in.
  const price = listing.retailPricePerUnit == null
    ? null
    : pricePerKg(listing.retailPricePerUnit, listing.unit);
  const stockKg = toKg(listing.remainingQuantity, listing.unit);
  const href = listingHref(listing, role);
  const inCart = quantityOf(listing.id);

  // Only a signed-in shopper has a basket to fill. A guest is shopping too, but
  // their ADD has to go through signup first, and a farmer or buyer is being
  // shown the lot rather than sold it.
  const canAddToCart = role === 'CONSUMER';

  // The opening quantity, matching the product page: one kilo, or whatever is
  // left if the lot is nearly out.
  const firstQty = Math.min(1, stockKg);

  return (
    <div className="st-card">
      <Link to={href} className="st-card-img" aria-label={`${listing.cropName}${listing.cropVariety ? ` — ${listing.cropVariety}` : ''}`}>
        {image
          ? <img src={image} alt={listing.cropName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <span style={{ fontSize: 44 }}>🌾</span>}
        <span className="st-grade">{listing.organic ? 'Organic' : `Grade ${listing.qualityGrade}`}</span>
      </Link>
      <div className="st-card-body">
        <div className="st-name">{listing.cropName}</div>
        <div className="st-meta">
          {listing.cropVariety ? `${listing.cropVariety} · ` : ''}{shopName ?? listing.location}
        </div>
        <div className="st-qty">{formatWeight(stockKg)} left</div>
        {shopping && (
          <span className="cn-lane" style={{ ['--lane-color' as string]: lotLane.color }}>
            {lotLane.promise}
          </span>
        )}
        <div className="st-price-row">
          <div>
            <div className="st-price">
              {price != null ? formatCurrency(price, listing.currency) : '—'}
              <span className="st-unit">/kg</span>
            </div>
          </div>
          {!canAddToCart ? (
            /* A guest is being sold a pack too, so their card still says ADD —
               it just lands on signup, which is the funnel. A farmer or buyer
               gets VIEW, onto the lot page built for them. */
            <Link to={href} className="st-add">{shopping ? 'ADD' : 'VIEW'}</Link>
          ) : inCart > 0 ? (
            <QuantityStepper
              value={inCart}
              onChange={(q) => setQuantity(listing.id, q)}
              max={stockKg}
              size="sm"
              onEmpty={() => remove(listing.id)}
            />
          ) : (
            <button
              type="button"
              className="st-add"
              onClick={() => add(listing, firstQty)}
              // Nothing left to add, and a card that lets you add zero kilos
              // would only fail at the checkout.
              disabled={price == null || stockKg <= 0}
            >
              ADD
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Asked once, before any produce is shown, and re-openable from the header
// chip. A signed-in shopper's pick writes User.location through the ordinary
// account endpoint, so the city doubles as the checkout's default delivery
// address; a guest has no account, so theirs stays in localStorage until they
// have one.
// =============================================================================
// ShopCard — one counter in the shopper's city
// =============================================================================
// The storefront's top level. What a shopper needs to choose between counters
// is what is on them and what it starts at, NOT a hero image of one vegetable:
// "12 items, from Rs 17/kg" decides where to go, a photo of an onion does not.
// =============================================================================
function ShopCard({ shop }: { shop: RetailShop }) {
  const kind = shop.sellerType === 'LOCAL_SHOP'
    ? (shopTypeLabel(shop.shopType) ?? 'Local shop')
    : SELLER_TYPE_LABEL[shop.sellerType];
  const lane = laneMeta(shop.sellerType);

  return (
    <Link to={`/store/${shop.id}`} className="cb-card cn-shop-card">
      <div className="cn-shop-head">
        <div className="cn-shop-name">{shop.name}</div>
        <div className="cn-shop-kind">
          {kind}
          {shop.verified && <span className="cn-shop-tick" title="Verified by CropBid"> ✓</span>}
        </div>
      </div>

      {/* Repeated on the card even though the section above already says it:
          a shopper who scrolled past the heading, or who followed a link
          straight to a card, still has to know when it turns up. */}
      <span className="cn-lane" style={{ ['--lane-color' as string]: lane.color }}>
        {lane.promise}
      </span>

      <div className="cn-shop-crops">
        {/* What they actually stock, which is the real reason to pick one
            counter over another. Four is what fits on one line on a phone. */}
        {shop.crops.slice(0, 4).join(' · ')}
        {shop.crops.length > 4 && ` +${shop.crops.length - 4} more`}
      </div>

      <div className="cn-shop-foot">
        <span>{shop.itemCount} {shop.itemCount === 1 ? 'item' : 'items'}</span>
        {shop.fromPricePerKg != null && (
          <span className="cb-mono">
            from {formatCurrency(shop.fromPricePerKg, shop.currency)}<span className="st-unit">/kg</span>
          </span>
        )}
      </div>
      {shop.organicCount > 0 && (
        <div className="cn-shop-organic">☘ {shop.organicCount} organic</div>
      )}
    </Link>
  );
}

function CityPicker({
  cities,
  failed,
  dropped,
  current,
  signedIn,
  onSaved,
  onRetry,
  onCancel,
}: {
  /** Null while they load. */
  cities: RetailCity[] | null;
  failed: boolean;
  /** The saved city, when CropBid no longer delivers there. */
  dropped: string | null;
  current?: string | null;
  signedIn: boolean;
  onSaved: (city: string) => void;
  onRetry: () => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState('');
  const [looking, setLooking] = useState(false);
  const [answer, setAnswer] = useState<Whereabouts | null>(null);
  const [pin, setPin] = useState('');
  // The PIN code last checked and not on the list, '' while there is none.
  const [notServed, setNotServed] = useState('');
  const [checking, setChecking] = useState(false);
  // A city clicked while the browser is still looking wins over a late answer.
  const asked = useRef(0);
  useEffect(() => () => { asked.current++; }, []);
  const names = (cities ?? []).map((c) => c.city).join(' & ');
  const outside = answer?.kind === 'outside' || notServed !== '';
  // An API from before the lists sends none, and has nothing to check against.
  const canCheckPin = (cities ?? []).some((c) => c.pins);

  // The browser's own question comes after the click, never on opening the
  // page: a permission asked for out of nowhere is refused, and stays refused.
  async function locate() {
    const mine = ++asked.current;
    setAnswer(null);
    setNotServed('');
    setLooking(true);
    const got = await whereAmI(cities ?? [], latest());
    if (mine !== asked.current) return;
    setLooking(false);
    if (got.kind === 'inside') choose(got.city);
    else setAnswer(got);
  }

  // The list as an admin has it now, not as it was when this page opened. With
  // no answer the one on hand will do: the order is checked again on the server.
  const latest = () => api.get<RetailCity[]>('/browse/cities').then((r) => r.data).catch(() => cities ?? []);

  async function checkTyped(e: React.FormEvent) {
    e.preventDefault();
    if (pin.length !== 6 || saving !== '' || checking) return;
    const mine = ++asked.current;
    setLooking(false);
    setAnswer(null);
    setNotServed('');
    setChecking(true);
    const city = cityForPin(pin, await latest());
    setChecking(false);
    if (mine !== asked.current) return;
    if (city) choose(city);
    else setNotServed(pin);
  }

  async function choose(city: string) {
    asked.current++;
    setLooking(false);
    if (!signedIn) {
      saveGuestCity(city);
      onSaved(city);
      return;
    }
    setSaving(city);
    try {
      const { data } = await api.patch('/auth/me', { location: city });
      onSaved(data.user?.location ?? city);
    } catch (err: any) {
      toast.error(err.response?.data?.message || t('Could not save your city'));
      setSaving('');
    }
  }

  return (
    <section id="shelf" className="st-rail">
      <div className="st-rail-head">
        <div>
          <span className="cb-eyebrow">{t('Delivery')}</span>
          <h2 className="st-rail-title">{t('Do we deliver to you?')}</h2>
        </div>
      </div>

      <div className="cb-card" style={{ padding: 24 }}>
        <p className="cb-body" style={{ marginBottom: 4 }}>
          {dropped
            ? t('We do not deliver to homes in {{city}} right now. Pick another city.', { city: dropped })
            : names
              ? t('CropBid delivers to homes in {{cities}} for now.', { cities: names })
              : t('Pick your city to see what we can bring to your door.')}
        </p>

        {failed ? (
          <div style={{ marginTop: 12 }}>
            <p className="cb-small" style={{ color: 'var(--cb-ink-3)' }}>{t('Could not load the cities.')}</p>
            <Button variant="ghost" size="sm" style={{ marginTop: 10 }} onClick={onRetry}>{t('Try again')}</Button>
          </div>
        ) : cities === null ? (
          <div style={{ marginTop: 16, maxWidth: 220 }}><Skeleton height={36} /></div>
        ) : (
          <>
          {canCheckPin && (
            <form onSubmit={checkTyped} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', marginTop: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="cb-small">{t('Your PIN code')}</span>
                <input className="lz-pin" inputMode="numeric" autoComplete="postal-code"
                  value={pin} placeholder="440010"
                  onChange={(e) => { asked.current++; setLooking(false); setPin(pinDigits(e.target.value)); setNotServed(''); }} />
              </label>
              <Button type="submit" disabled={pin.length !== 6 || saving !== '' || checking}>{t('Check')}</Button>
            </form>
          )}
          {outside ? (
            <div role="status" className="lz-outside">
              <strong>
                {notServed ? t("We don't deliver to {{pin}} yet", { pin: notServed }) : t('We are not where you are yet')}
              </strong>
              <p className="cb-small" style={{ margin: '4px 0 10px', color: 'var(--cb-ink-2)' }}>
                {t('You can still order for someone in {{cities}}: pick their city below. Mandi rates and selling your crop work all over India.', { cities: names })}
              </p>
              <Link className="cb-btn cb-btn-ghost cb-btn-sm" to="/rates">{t('See mandi rates')}</Link>{' '}
              <Link className="cb-btn cb-btn-ghost cb-btn-sm" to="/partner">{t('Sell or buy in bulk')}</Link>
            </div>
          ) : (
            <div style={{ marginTop: 14 }}>
              <Button variant={canCheckPin ? 'ghost' : 'primary'} onClick={locate} disabled={looking || saving !== ''}>
                {looking ? t('Checking where you are…') : t('Use my location')}
              </Button>
              <p className="cb-tiny" style={{ margin: '8px 0 0', color: 'var(--cb-ink-3)' }}>
                {t('Your browser checks this by itself. Only the city is saved, never your exact place.')}
              </p>
              {answer && (
                <p role="status" className="cb-small" style={{ margin: '10px 0 0', color: 'var(--cb-ember)' }}>
                  {answer.kind === 'refused'
                    ? t('Location is not allowed for CropBid. That is fine: pick your city below.')
                    : t('Your browser could not tell where you are. Pick your city below.')}
                </p>
              )}
            </div>
          )}
          <p className="cb-small" style={{ margin: '18px 0 0', color: 'var(--cb-ink-2)' }}>
            {outside ? t('Ordering for someone there?') : t('Or pick your city')}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            {cities.map((c) => (
              <button
                key={`${c.city}-${c.state}`}
                type="button"
                className={`cb-pill ${current?.toLowerCase() === c.city.toLowerCase() ? 'active' : ''}`}
                disabled={saving !== ''}
                onClick={() => choose(c.city)}
              >
                {saving === c.city ? t('Saving…') : c.city}
                <span className="cb-tiny" style={{ color: 'inherit', opacity: 0.7, marginLeft: 6 }}>{c.state}</span>
              </button>
            ))}
          </div>
          </>
        )}

        {onCancel && (
          <div style={{ marginTop: 18 }}>
            <Button variant="ghost" onClick={onCancel}>{t('Cancel')}</Button>
          </div>
        )}
      </div>
    </section>
  );
}

// Something fetched for one city. Tagged with it, so "still loading" is derived
// rather than set: changing city makes the tag stop matching, which IS the
// loading state, and one city's produce is never shown under another's name.
// `rows` is null when the fetch failed, which is not the same as an empty shelf
// and must not be reported as one.
interface ForCity<T> { city: string; rows: T[] | null }
const rowsFor = <T,>(got: ForCity<T> | null, city: string): T[] | null | 'loading' =>
  (got?.city === city ? got.rows : 'loading');

export function LiveShelf({ query }: { query?: string }) {
  const { user } = useAuth();

  // Who is being sold a pack, and who is browsing lots. Guests count as
  // shoppers: the storefront is what a stranger lands on, and a household pack
  // is what it offers them. Farmers, buyers and admins work in lots that move
  // by the tonne, where freight across a state is ordinary — so they get the
  // whole open market, nationwide, and no delivery city is asked for.
  const shopping = !user || user.role === 'CONSUMER';
  const q = query?.trim().toLowerCase() ?? '';

  return shopping ? <HouseholdShelf q={q} query={query?.trim() ?? ''} /> : <TradeShelf q={q} query={query?.trim() ?? ''} />;
}

function HouseholdShelf({ q, query }: { q: string; query: string }) {
  const { t } = useTranslation();
  const { user, updateUser } = useAuth();
  const { openAuth, isAuthOpen } = useAuthModal();
  const { quantityOf, add } = useCart();

  const [cities, setCities] = useState<RetailCity[] | null>(null);
  const [citiesFailed, setCitiesFailed] = useState(false);
  const [changingCity, setChangingCity] = useState(false);
  const [lane, setLane] = useState<'fresh' | 'shops'>('fresh');
  // Bumped to ask for everything again.
  const [nonce, setNonce] = useState(0);
  const retry = () => setNonce((n) => n + 1);

  // A guest's city has nowhere to live but this component, so it is state; a
  // signed-in shopper's comes off the account, which is the single source of
  // truth for them (the header chip and checkout read the same field).
  const [guestCity, setGuestCity] = useState(loadGuestCity);
  const saved = user ? (user.location?.trim() || '') : guestCity;
  // A city saved before CropBid stopped delivering there (Pune, 2026-10-03)
  // would otherwise be an empty shop with no way to tell why.
  const dropped = saved !== '' && cities !== null && !cities.some((c) => c.city.toLowerCase() === saved.toLowerCase());
  const city = dropped ? '' : saved;

  useEffect(() => {
    let on = true;
    api.get('/browse/cities')
      .then(({ data }) => { if (on) { setCities(data ?? []); setCitiesFailed(false); } })
      .catch(() => { if (on) setCitiesFailed(true); });
    return () => { on = false; };
  }, [nonce]);

  // The city picked before signing in goes onto the account, so nobody is asked
  // the same question twice in a minute.
  const carryCity = user && !saved && cities?.some((c) => c.city === guestCity) ? guestCity : null;
  useEffect(() => {
    if (!carryCity || !user) return;
    let on = true;
    api.patch('/auth/me', { location: carryCity })
      .then(({ data }) => { if (on) updateUser({ ...user, location: data.user?.location ?? carryCity }); })
      .catch(() => {});
    return () => { on = false; };
    // Once per account and city; `user` is a new object on every update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carryCity, user?.id]);

  const [fresh, setFresh] = useState<ForCity<Listing> | null>(null);
  const [shops, setShops] = useState<ForCity<RetailShop> | null>(null);
  // Every lot sold direct in the city, for a search: a query is about produce,
  // and crosses counters by nature.
  const [shelf, setShelf] = useState<ForCity<Listing> | null>(null);

  useEffect(() => {
    if (!city) return;
    let on = true;
    api.get('/browse/fresh', { params: { city } })
      .then(({ data }) => {
        if (on) setFresh({ city, rows: (data.sections ?? []).flatMap((s: { listings: Listing[] }) => s.listings) });
      })
      .catch(() => { if (on) setFresh({ city, rows: null }); });
    api.get('/browse/shops', { params: { city } })
      .then(({ data }) => { if (on) setShops({ city, rows: data.shops ?? [] }); })
      .catch(() => { if (on) setShops({ city, rows: null }); });
    api.get('/browse', { params: { directSale: true, excludeFresh: true, location: city, limit: SHELF_LIMIT } })
      .then(({ data }) => { if (on) setShelf({ city, rows: data.listings ?? [] }); })
      .catch(() => { if (on) setShelf({ city, rows: null }); });
    // What was all ordered today is open again at midnight, so a page left open
    // asks once more just after it.
    const midnight = setTimeout(retry, msUntilCutoff(new Date()) + 5_000);
    return () => { on = false; clearTimeout(midnight); };
  }, [city, nonce]);

  // A size pressed by a guest waits for the sign-in window, then lands in the
  // basket. Never over an amount already in it, and dropped if the window is
  // closed or the account is not a shopper's here.
  const [picked, setPicked] = useState<{ listing: Listing; kg: number } | null>(null);
  useEffect(() => {
    if (!picked) return;
    if (!user) { if (!isAuthOpen) setPicked(null); return; }
    if (!city && carryCity) return;
    if (picked.listing.location.toLowerCase() === city.toLowerCase() && quantityOf(picked.listing.id) === 0) {
      add(picked.listing, picked.kg);
    }
    setPicked(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, user, city, carryCity, isAuthOpen]);
  const onGuestPick = user ? null : (listing: Listing, kg: number) => {
    setPicked({ listing, kg });
    openAuth();
  };

  const freshRows = rowsFor(fresh, city);
  const shopRows = rowsFor(shops, city);
  const shelfRows = rowsFor(shelf, city);
  const onSale = useMemo(() => (Array.isArray(freshRows) ? orderableFresh(freshRows) : []), [freshRows]);

  if (!city || changingCity) {
    return (
      <CityPicker
        cities={cities}
        failed={citiesFailed}
        dropped={dropped ? saved : null}
        current={city || null}
        signedIn={!!user}
        onSaved={(next) => {
          if (user) updateUser({ ...user, location: next });
          else setGuestCity(next);
          setChangingCity(false);
        }}
        onRetry={retry}
        onCancel={city ? () => setChangingCity(false) : undefined}
      />
    );
  }

  const cityButton = (
    <button type="button" className="cb-btn cb-btn-ghost cb-btn-sm" onClick={() => setChangingCity(true)}>
      {t('Delivering to {{city}}', { city })} · {t('change')}
    </button>
  );

  // ---- a search: Fresh first, then every shop's and farm's lots -------------
  if (q) {
    const loading = freshRows === 'loading' || shelfRows === 'loading';
    const freshHits = orderableFresh(onSale, q);
    const hits = (Array.isArray(shelfRows) ? shelfRows : []).filter((l) =>
      [l.cropName, l.cropVariety, l.location].filter(Boolean).join(' ').toLowerCase().includes(q));
    const total = freshHits.length + hits.length;
    return (
      <section id="shelf" className="st-rail">
        <div className="st-rail-head">
          <div>
            <span className="cb-eyebrow">{total === 1 ? t('1 item') : t('{{n}} items', { n: total })}</span>
            <h2 className="st-rail-title">{t('Results for “{{query}}”', { query })}</h2>
          </div>
          {cityButton}
        </div>
        {loading ? <Loading height={260} /> : total === 0 ? (
          <Note title={freshRows === null || shelfRows === null
            ? t('Could not load everything. Try again.')
            : t('Nothing matches. Try another name.')}
          >
            {(freshRows === null || shelfRows === null) && <Button variant="ghost" onClick={retry}>{t('Try again')}</Button>}
          </Note>
        ) : (
          <div className="cn-grid">
            {freshHits.map((l) => <FreshCard key={l.id} listing={l} onGuestPick={onGuestPick} />)}
            {hits.map((l) => <ShelfCard key={l.id} listing={l} role={user?.role} shopping />)}
          </div>
        )}
      </section>
    );
  }

  const localShops = Array.isArray(shopRows) ? shopRows.filter((s) => laneFor(s.sellerType) === 'QUICK') : [];
  const farms = Array.isArray(shopRows) ? shopRows.filter((s) => laneFor(s.sellerType) === 'NEXT_MORNING') : [];

  return (
    <section id="shelf" className="st-rail">
      <div className="st-rail-head">
        <div className="fr-tabs">
          {([['fresh', t('Fresh'), t('By morning')], ['shops', t('Local shops'), t('Same day')]] as const).map(([id, title, when]) => (
            <button
              key={id}
              type="button"
              aria-pressed={lane === id}
              className={`fr-tab ${lane === id ? 'on' : ''}`}
              onClick={() => setLane(id)}
            >
              <strong>{title}</strong>
              <span>{when}</span>
            </button>
          ))}
        </div>
        {cityButton}
      </div>

      {lane === 'fresh' ? (
        <div className="cn-lane-stack" style={{ gap: 26 }}>
          {/* No clock over an empty list: it would count down to nothing. */}
          {onSale.length > 0 && <FreshClock />}
          {freshRows === 'loading' ? <Loading height={230} />
            : freshRows === null ? (
              <Note title={t('Could not load the list.')}>
                <Button variant="ghost" onClick={retry}>{t('Try again')}</Button>
              </Note>
            ) : onSale.length > 0 ? <FreshList listings={onSale} onGuestPick={onGuestPick} />
              : (
                <Note title={freshRows.length > 0
                  ? t('All ordered for today. The list opens again at midnight.')
                  : t('Nothing on the list right now')}
                />
              )}
          {/* A farm selling direct in this city: its own lots at its own prices,
              on the same morning. Nothing is said when there is none. */}
          {farms.length > 0 && (
            <div className="cn-lane-group">
              <div className="cn-lane-head">
                <h3 className="cn-lane-title">{t(LANES.NEXT_MORNING.title)}</h3>
                <p className="cn-lane-why">{t(LANES.NEXT_MORNING.rationale)}</p>
              </div>
              <div className="cn-grid">{farms.map((shop) => <ShopCard key={shop.id} shop={shop} />)}</div>
            </div>
          )}
        </div>
      ) : shopRows === 'loading' ? <Loading height={150} />
        : shopRows === null ? (
          <Note title={t('Could not load the shops.')}>
            <Button variant="ghost" onClick={retry}>{t('Try again')}</Button>
          </Note>
        ) : localShops.length > 0 ? (
          <div className="cn-lane-group">
            <p className="cn-lane-why">{t(LANES.QUICK.rationale)}</p>
            <div className="cn-grid">{localShops.map((shop) => <ShopCard key={shop.id} shop={shop} />)}</div>
          </div>
        ) : (
          <Note
            title={t('Shops opening soon')}
            body={t('Soon you can order from shops near you in {{city}} and get it the same day.', { city })}
          >
            <Button variant="ghost" onClick={() => setLane('fresh')}>{t('Order from Fresh')}</Button>
          </Note>
        )}
    </section>
  );
}

// A farmer, buyer or admin on the homepage: every open lot, nationwide.
function TradeShelf({ q, query }: { q: string; query: string }) {
  const { user } = useAuth();
  const [listings, setListings] = useState<Listing[] | null>(null);

  useEffect(() => {
    let on = true;
    api.get('/browse', { params: { limit: SHELF_LIMIT } })
      // An empty shelf and a failed fetch look the same to the viewer, and both
      // are "nothing here right now" — no error state worth its own UI.
      .then(({ data }) => { if (on) setListings(data.listings ?? []); })
      .catch(() => { if (on) setListings([]); });
    return () => { on = false; };
  }, []);

  const visible = (listings ?? []).filter((l) =>
    !q || [l.cropName, l.cropVariety, l.location].filter(Boolean).join(' ').toLowerCase().includes(q));

  return (
    <section id="shelf" className="st-rail">
      <div className="st-rail-head">
        <div>
          <span className="cb-eyebrow">
            {q ? `${visible.length} ${visible.length === 1 ? 'item' : 'items'} found` : 'Every lot open on the market'}
          </span>
          <h2 className="st-rail-title">{q ? `Results for “${query}”` : 'Available now'}</h2>
        </div>
      </div>
      {listings === null ? <Loading height={260} /> : visible.length === 0 ? (
        // The honest empty market: no invented lot fills the gap.
        <Note
          title={q ? 'Nothing matches that search.' : 'No lots are open on the market right now.'}
          body="New lots appear here the moment a farmer lists one."
        />
      ) : (
        <div className="cn-grid">
          {visible.map((l) => <ShelfCard key={l.id} listing={l} role={user?.role} shopping={false} />)}
        </div>
      )}
    </section>
  );
}

function Loading({ height }: { height: number }) {
  return (
    <div className="cn-grid">
      <Skeleton height={height} />
      <Skeleton height={height} />
      <Skeleton height={height} />
      <Skeleton height={height} />
    </div>
  );
}

function Note({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="cb-card" style={{ textAlign: 'center', padding: '40px 24px' }}>
      <p className="cb-body" style={{ marginBottom: 4 }}>{title}</p>
      {body && <p className="cb-small" style={{ color: 'var(--cb-ink-3)' }}>{body}</p>}
      {children && <div style={{ marginTop: 16 }}>{children}</div>}
    </div>
  );
}
