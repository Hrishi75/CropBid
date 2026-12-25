// =============================================================================
// Checkout — turn the basket into real orders
// =============================================================================
// ONE BASKET, ONE ORDER PER SHOP, ONE PAYMENT
// Each shop delivers separately, so POST /retail-orders takes one shop's lines
// at a time: it claims their stock and works out that shop's delivery fee (free
// from ₹200, ₹30 below). Inside it every lot is still its own settlement,
// released when that lot arrives. A basket from three shops is three orders,
// and the page says so before the shopper commits.
//
// But it is ONE payment, opened the moment the orders exist, like any grocery
// app: sending a shopper off to find a pay button is a lost payment, and two
// approvals in a row for one basket is another. Closing the payment window
// leaves the orders waiting in Orders, which has a button for exactly that.
//
// A SHOP'S ORDER IS ALL OR NOTHING, THE BASKET IS NOT
// If one of a shop's lots has sold out underneath the basket, that shop's whole
// order fails, because a delivery fee worked out on four items is wrong for
// three. Other shops are separate requests and may already have succeeded, and
// a client cannot unwind those. So the shops that worked leave the cart, the
// ones that failed STAY in it with the reason, and the shopper is told which.
//
// AND A FAILURE IS NOT ALWAYS A FAILURE
// A request whose response is lost on the way back is indistinguishable here
// from one the server rejected: both land in the catch, and both leave the
// shop's lots sitting in the cart looking unbought. Every line therefore
// carries a purchaseKey (see CartContext), sent as that line's idempotencyKey,
// and a retry with the same keys returns the order that already exists instead
// of claiming the stock again. The keys live in the stored cart rather than in
// this component, because a shopper whose request vanished may well reload the
// page before trying again.
//
// THE FEE THE SHOPPER SAW IS SENT WITH THE ORDER
// If a re-price has moved a shop across ₹200 since the bill was drawn, the
// server refuses rather than charge a fee nobody was shown.
//
// THE ADDRESS IS A DOOR, NOT A CITY
// It starts as the default address saved in the app, or empty. It used to start
// as the profile's location, which for a shopper is the city they picked, so
// "Nagpur" passed the length check and an order could be placed to it.
//
// THE PIN CODE HAS ITS OWN BOX, because it is what decides whether we go there
// (utils/deliveryArea): the city is only what somebody picked. It is sent as the
// end of the address, which is where the server reads and checks it.
//
// AND THE EXACT SPOT, if they are standing there and press for it (DoorSpotField).
// Written addresses are hard to find, and nobody is awake to ask when it is
// delivered.
// =============================================================================

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Skeleton } from '../../components/ui/Skeleton';
import { ArrowIcon } from '../../components/ui/Brand';
import { useAuth } from '../../context/AuthContext';
import { useCart } from '../../context/CartContext';
import { formatExact as formatCurrency } from '../../utils/currency';
import { formatWeight, pricePerKg, toKg } from '../../utils/units';
import { LANES } from '../../utils/delivery';
import { cropImageFor } from '../../utils/cropImages';
import { cropNames, soldBy } from '../../utils/fresh';
import { deliveryMorning, formatDeliveryDay } from '../../utils/freshWindow';
import { joinPin, pinDigits, splitPin, usePinCheck } from '../../utils/deliveryArea';
import { doorKey, savedSpot, type DoorSpot } from '../../utils/doorSpot';
import { BillDetails } from './BillDetails';
import { DoorSpotField } from './DoorSpotField';
import { useCartLines } from './cartLines';
import { payRetailOrders } from './payRetailOrders';
import api from '../../lib/axios';
import toast from 'react-hot-toast';
import type { Listing, RetailOrder } from '../../types';

interface SavedAddress {
  id: string; label: string; line: string; landmark: string | null; city: string; phone: string | null; isDefault: boolean;
  lat?: number | null; lng?: number | null;
}

/** A saved address as this page writes it: the landmark goes on the end of the line. */
function filledFrom(a: SavedAddress): { text: string; pin: string } {
  const at = splitPin(a.line);
  return { text: [at.text, a.landmark].filter(Boolean).join(', '), pin: at.pin };
}

/** Whether this is the saved address that these words, as a doorKey, belong to. */
function isAt(a: SavedAddress, city: string, key: string): boolean {
  const line = filledFrom(a);
  return key !== '' && a.city.toLowerCase() === city.toLowerCase() && doorKey(line.text, line.pin) === key;
}

// These go one after another, so one that never answers would hold up the rest.
// `owner` is the account it is for: a save still waiting when somebody else
// signs in here must not run as them, and the server refuses it.
const forOwner = (owner?: string) => ({ timeout: 20_000, headers: owner ? { 'X-For-User': owner } : {} });
const addressBook = (owner?: string) => api.get<{ addresses: SavedAddress[] }>('/addresses', forOwner(owner)).then((r) => r.data.addresses ?? []);

export function Checkout() {
  const { i18n } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { items, removeMany } = useCart();
  const city = user?.location?.trim() || '';
  // Whose address book this is. Its saves can outlast this page and the sign-in
  // it was opened with, so each one says who it is for.
  const owner = user?.id;
  const bill = useCartLines(items, city);

  const [placing, setPlacing] = useState(false);
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const { check: pinCheck, recheck: recheckPin } = usePinCheck(pin, city);
  const [phone, setPhone] = useState(user?.phone || '');
  const [touched, setTouched] = useState(false);
  // The address book, null until it has loaded.
  const [book, setBook] = useState<SavedAddress[] | null>(null);
  // The last one shown, so that the field can say when an edit left it out.
  const [spot, setSpot] = useState<DoorSpot | null>(null);
  // What was saved or removed on this page, by address. It outranks the book: the
  // answer to an earlier press can arrive after a later one, and a spot somebody
  // removed must not come back with it.
  const [marks, setMarks] = useState<Record<string, DoorSpot | null>>({});
  // The book as the server last gave it, null while that is not known, and the
  // reads and writes waiting for it. One at a time, so that the last thing
  // pressed is also the last thing the server hears.
  const rows = useRef<SavedAddress[] | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [locating, setLocating] = useState(false);
  const typing = useRef(false);

  // An empty basket has nothing to check out, and the cart page is where the
  // shopper can see that and act on it. Guarded in an effect so the redirect
  // also fires when the last row is removed from another tab mid-checkout.
  useEffect(() => {
    if (items.length === 0 && !placing) navigate('/cart', { replace: true });
  }, [items.length, placing, navigate]);

  // Never over what they have started typing, and nothing on a failed fetch:
  // the box is there to type in either way.
  useEffect(() => {
    let on = true;
    queue.current = queue.current
      .then(() => addressBook(owner))
      .then((list) => {
        if (!on) return;
        rows.current = list;
        setBook(list);
        const mine = list.find((a) => a.isDefault && a.city.toLowerCase() === city.toLowerCase());
        if (!mine) return;
        const at = filledFrom(mine);
        setAddress((typed) => typed || at.text);
        setPin((typed) => typed || at.pin);
        if (!typing.current) setSpot(savedSpot(mine, doorKey(at.text, at.pin)));
        if (mine.phone) setPhone((typed) => typed || mine.phone!);
      })
      .catch(() => {});
    return () => { on = false; };
  }, [city, owner]);

  const addressValid = address.trim().length >= 6 && address.trim().toLowerCase() !== city.toLowerCase();

  // Somebody used to typing it on the end of the address has given it already.
  const end = splitPin(address);
  const written = end.pin && (pin === '' || pin === end.pin) ? end : { text: address, pin };
  function leaveAddress() {
    setTouched(true);
    setAddress(written.text);
    setPin(written.pin);
  }

  // The exact spot of the address as it is written now: marked here, or kept
  // with the saved address these words belong to.
  const at = doorKey(address, pin);
  const saved = book?.find((a) => isAt(a, city, at));
  const door = at in marks ? marks[at] : saved ? savedSpot(saved, at) : null;

  // Kept with the address too, or it would have to be pressed on every order. An
  // address typed here by somebody with none saved becomes their first.
  function changeSpot(next: DoorSpot | null) {
    const key = next?.at ?? at;
    const where = next ? { lat: next.lat, lng: next.lng } : null;
    const first = { label: 'My home', line: joinPin(written.text, written.pin), city, phone: phoneValid ? phone.trim() : null, spot: where };
    setSpot(next);
    setMarks((all) => ({ ...all, [key]: next }));

    let known = false;
    queue.current = queue.current.then(async () => {
      const list = rows.current ?? await addressBook(owner);
      const row = list.find((a) => isAt(a, city, key));
      known = !!row;
      if (row) {
        const { id, label, line, landmark, phone: rings } = row;
        rows.current = list;
        await api.put(`/addresses/${id}`, { label, line, city: row.city, landmark, phone: rings, spot: where }, forOwner(owner));
      } else if (where && list.length === 0) {
        // Not known again until it answers: a create that fails may have worked.
        rows.current = null;
        const made = await api.post<SavedAddress>('/addresses', first, forOwner(owner)).then((r) => r.data);
        rows.current = [made];
        setBook([made]);
      }
    }).catch((err) => {
      // Signed out, or somebody else is here now: not for them to read about.
      const gone = [401, 403].includes(err.response?.status);
      // An address that could not be made is no loss. One that still holds a
      // spot they changed or removed is.
      if (!gone && (known || !where)) toast.error(err.response?.data?.message || 'Your saved address was not updated. This order is not affected.');
    });
  }
  // Same shape the signup form enforces, for the same reason: a delivery phone
  // that can't be dialled is worse than no order.
  const phoneValid =
    /^[+0-9][0-9\s\-()]*$/.test(phone.trim())
    && phone.trim().length <= 20
    && phone.replace(/[^0-9]/g, '').length >= 7;

  // The morning an order paid for now arrives.
  const freshDay = () => formatDeliveryDay(deliveryMorning(new Date()), i18n.language);

  async function handlePlaceOrder() {
    setTouched(true);
    const shops = bill.shops.filter((shop) => shop.orderable.length > 0);
    if (!addressValid || pinCheck.kind === 'incomplete' || !phoneValid || shops.length === 0 || bill.deliveryFee === null) return;

    setPlacing(true);
    if ((await recheckPin()).kind !== 'ok') { setPlacing(false); return; }

    const placedLots: string[] = [];
    const placedOrders: RetailOrder[] = [];
    // Whether any of it is Fresh, which is bought for the orders paid by midnight.
    let placedFresh = false;
    const failures: { name: string; message: string }[] = [];
    // A 409 means something on the bill moved under the shopper: a price
    // across ₹200, a fee, the stock. The bill is re-read afterwards so the next
    // attempt is made on what the server now says, not on the cached rules.
    let billStale = false;

    // Sequential, not Promise.all: each call decrements stock, and a seller
    // watching their listings should see orders arrive as orders, not as a
    // burst of parallel writes racing each other's stock claims.
    for (const shop of shops) {
      try {
        const { data: order } = await api.post<RetailOrder>('/retail-orders', {
          lines: shop.orderable.map((line) => ({
            listingId: line.item.listingId,
            // The one place kilograms turn back into the lot's own unit, worked
            // out in cartLines with the LIVE unit rather than the snapshot on
            // line.item: a seller can change an active listing's denomination
            // while it sits in the basket, and converting with the stale one
            // sends a 1 kg order the server reads as 1 quintal.
            quantity: line.orderQuantity,
            // The unit that conversion used, so the server can refuse the
            // mismatch instead of silently rescaling the order by a hundred.
            unit: line.unit,
            // The line's own key, minted when it was added and re-minted
            // whenever its quantity moved. A failure leaves the shop in the
            // cart carrying them, so pressing Place order again replays THIS
            // order rather than making a second one.
            idempotencyKey: line.item.purchaseKey,
          })),
          deliveryAddress: joinPin(address, pin),
          contactPhone: phone.trim(),
          spot: door ? { lat: door.lat, lng: door.lng } : undefined,
          deliveryFee: shop.deliveryFee,
          // Sent so the server charges it: it charges none to a client that does not.
          handlingFee: shop.handlingFee,
        });
        placedOrders.push(order);
        if (shop.fresh) placedFresh = true;
        placedLots.push(...shop.orderable.map((line) => line.item.listingId));
      } catch (err: any) {
        if (err.response?.status === 409) billStale = true;
        failures.push({
          name: shop.sellerName ?? 'One shop',
          message: err.response?.data?.message || 'Could not be ordered',
        });
      }
    }

    // Only what actually became an order leaves the basket.
    if (placedLots.length > 0) removeMany(placedLots);
    if (billStale) bill.reload();

    if (placedOrders.length === 0) {
      toast.error(failures[0]?.message || 'Could not place your order');
      setPlacing(false);
      return;
    }

    if (failures.length > 0) {
      toast.error(
        `${failures.length} of ${placedOrders.length + failures.length} orders could not be placed. ` +
        `${failures.map((f) => `${f.name}: ${f.message}`).join(' ')} ` +
        'Those items are still in your cart.',
        { duration: 8000 },
      );
    }

    // Pay for everything that was placed, in one go. `placing` stays true
    // throughout: the placed lots have left the basket, and the guard at the
    // top would otherwise bounce an emptied checkout back to the cart behind
    // the payment window.
    const { outcome, message } = await payRetailOrders(
      placedOrders.map((o) => o.id),
      user,
      placedOrders.length === 1 ? 'Your order' : `${placedOrders.length} orders`,
    );
    const payLater = placedFresh
      ? 'Pay from Orders before midnight and your Fresh items arrive tomorrow morning.'
      : 'You can pay for it from Orders.';
    if (outcome === 'paid') {
      toast.success(placedFresh
        ? `Paid. Your Fresh order arrives ${freshDay()}, in the morning.`
        : 'Paid. Your order is placed. Follow it in Orders.');
    } else if (outcome === 'closed') {
      toast(`Your order is placed. ${payLater}`, { duration: 8000 });
    } else {
      toast.error(`Your order is placed, but not paid. ${message} ${payLater}`, { duration: 8000 });
    }
    navigate('/orders');
  }

  if (items.length === 0) return null;

  const blocked = bill.lines.length - bill.orderable.length;

  return (
    <DashboardLayout>
      <div className="cb-page-eyebrow">
        <Link to="/cart" style={{ color: 'inherit', textDecoration: 'none' }}>← Cart</Link>
        {' · '}Checkout
      </div>

      <div className="cn-split" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="cb-card">
            <div className="cb-eyebrow" style={{ marginBottom: 14 }}>Where should it go?</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <Input
                label="Delivery address"
                placeholder="Flat or house, street, area"
                value={address}
                onChange={(e) => { typing.current = true; setAddress(e.target.value); }}
                onBlur={leaveAddress}
                error={touched && !addressValid ? 'Enter your full address: flat or house, street and area' : undefined}
              />
              <Input
                label="PIN code"
                placeholder="6 digits"
                inputMode="numeric"
                autoComplete="postal-code"
                value={pin}
                onChange={(e) => { typing.current = true; setPin(pinDigits(e.target.value)); }}
                onBlur={() => setTouched(true)}
                error={pinCheck.kind === 'elsewhere'
                  ? `${pin} is in ${pinCheck.city}, and this order is for ${city}. Change your delivery city on the home page first.`
                  : pinCheck.kind === 'outside'
                  ? `We don't deliver to ${pin} yet. This order can go to addresses in ${city}.`
                  : touched && pinCheck.kind === 'incomplete' ? 'Enter the 6-digit PIN code' : undefined}
              />
              <DoorSpotField
                city={city}
                at={at}
                spot={door ?? spot}
                keptAs={saved?.label}
                onChange={changeSpot}
                onLooking={setLocating}
              />
              <Input
                label="Phone"
                placeholder="+91-9876543210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                onBlur={() => setTouched(true)}
                error={touched && !phoneValid ? 'Enter a valid phone number' : undefined}
                hint="CropBid uses this to deliver. The shop never sees it."
              />
            </div>
          </div>

          <div className="cb-card">
            <div className="cb-eyebrow" style={{ marginBottom: 14 }}>
              Your order{bill.orderCount > 1 ? `s · ${bill.orderCount}` : ''}
            </div>

            {bill.loading ? (
              <Skeleton height={64} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* One block per shop, because each is its own order: when it
                    arrives and what its delivery costs are stated here, the
                    last screen before money moves, not discovered after. */}
                {bill.shops.map((shop, si) => (
                  <div
                    key={shop.sellerId}
                    style={{
                      display: 'flex', flexDirection: 'column', gap: 12,
                      ...(si > 0 ? { paddingTop: 12, borderTop: '1px solid var(--cb-line)' } : {}),
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{shop.sellerName ?? 'Seller'}</div>
                        <div className="cb-tiny" style={{ color: shop.fresh ? 'var(--cb-forest)' : LANES[shop.lane].color }}>
                          {shop.fresh
                            ? `Pay before midnight: arrives ${freshDay()}, in the morning`
                            : LANES[shop.lane].promise}
                        </div>
                      </div>
                      {shop.orderable.length > 0 && shop.deliveryFee !== null && (
                        <div className="cb-tiny" style={{ textAlign: 'right', color: 'var(--cb-ink-3)' }}>
                          Delivery{' '}
                          <span className="cb-mono" style={{ color: shop.deliveryFee > 0 ? 'var(--cb-ink)' : 'var(--cb-forest)' }}>
                            {shop.deliveryFee > 0 ? formatCurrency(shop.deliveryFee, bill.currency) : 'Free'}
                          </span>
                        </div>
                      )}
                    </div>
                    {shop.lines.map((line) => {
                      const image = line.item.image || cropImageFor(line.item.cropName);
                      return (
                        <div
                          key={line.item.listingId}
                          style={{
                            display: 'flex', gap: 12, alignItems: 'center',
                            opacity: line.problem ? 0.55 : 1,
                          }}
                        >
                          <div style={{ width: 48, height: 48, borderRadius: 8, overflow: 'hidden', background: 'var(--cb-paper-2)', flexShrink: 0 }}>
                            {image
                              ? <img src={image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              : <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', fontSize: 20 }}>{line.item.fresh?.emoji ?? '🌾'}</div>}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 500, fontSize: 14 }}>{cropNames(line.item, i18n.language).name}</div>
                            <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>
                              {formatWeight(line.quantity, line.item.fresh?.liquid)} · {formatCurrency(pricePerKg(line.price, line.unit), line.item.currency)}/{soldBy(line.item.fresh)}
                            </div>
                            {line.problem && (
                              <div className="cb-tiny" style={{ color: 'var(--cb-ember)', marginTop: 2 }}>
                                {line.problem} <Link to="/cart" style={{ color: 'inherit' }}>Fix in cart</Link>
                              </div>
                            )}
                          </div>
                          <div className="cb-mono" style={{ fontSize: 14, whiteSpace: 'nowrap' }}>
                            {line.problem ? '—' : formatCurrency(line.lineTotal, line.item.currency)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="cn-aside" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {bill.loading ? (
            <Skeleton height={230} />
          ) : (
            <BillDetails
              itemCount={bill.orderable.length}
              itemsTotal={bill.itemsTotal}
              deliveryFee={bill.deliveryFee}
              handlingFee={bill.handlingFee}
              shopsPayingDelivery={bill.shopsPayingDelivery}
              toPay={bill.toPay}
              currency={bill.currency}
              rules={bill.rules}
              excludedCount={blocked}
              orderCount={bill.orderCount}
              freshOnly={bill.freshOnly}
            />
          )}

          {bill.rulesFailed ? (
            <Button size="lg" variant="ghost" style={{ width: '100%' }} onClick={bill.reload}>
              Couldn't load delivery charges. Try again
            </Button>
          ) : (
            <Button
              size="lg"
              style={{ width: '100%' }}
              loading={placing}
              disabled={bill.loading || bill.orderable.length === 0 || locating}
              onClick={handlePlaceOrder}
            >
              {bill.orderCount > 1 ? `Place ${bill.orderCount} orders and pay` : 'Place order and pay'}
              {bill.toPay !== null ? ` · ${formatCurrency(bill.toPay, bill.currency)}` : ''}
              <ArrowIcon />
            </Button>
          )}
        </aside>
      </div>
    </DashboardLayout>
  );
}

// =============================================================================
// BuyNowRedirect — keeps /checkout/:listingId?qty= working
// =============================================================================
// The shop used to send a shopper straight from a product to a one-lot
// checkout at this URL, and those links are bookmarked, pasted and sitting in
// old order emails. Rather than 404 them, the lot is put in the basket at the
// quantity the link carried and the shopper lands on the real checkout — the
// same order, now with anything else they had already picked.
// =============================================================================
export function BuyNowRedirect() {
  const { listingId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { add } = useCart();
  const qty = Number(params.get('qty')) || 0;

  useEffect(() => {
    let on = true;
    api.get(`/listings/${listingId}`)
      .then(({ data }: { data: Listing }) => {
        if (!on) return;
        // A link with no qty would otherwise add 0 and drop the row; fall back
        // to the same opening kilo the product page and the shelf both use.
        add(data, qty > 0 ? qty : Math.min(1, toKg(data.remainingQuantity, data.unit)));
        navigate('/checkout', { replace: true });
      })
      .catch(() => {
        if (!on) return;
        toast.error('Product not found');
        navigate('/', { replace: true });
      });
    return () => { on = false; };
    // add/navigate are stable; re-running on them would re-add the lot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listingId, qty]);

  return (
    <DashboardLayout>
      <Skeleton height={32} width={240} />
      <div style={{ marginTop: 16 }}><Skeleton height={320} /></div>
    </DashboardLayout>
  );
}
