// =============================================================================
// CheckoutScreen — turn the basket into real orders
// =============================================================================
// ONE BASKET, ONE ORDER PER SHOP, ONE PAYMENT
// Each shop delivers separately, so POST /retail-orders takes one shop's lines
// at a time: it claims their stock and works out that shop's delivery fee (free
// from ₹200, ₹30 below). Inside it every lot is still its own settlement,
// released when that lot arrives. A basket from three shops is three orders,
// and the screen says so before the shopper commits. Same as the web checkout.
//
// Then ONE payment for all of them, opened the moment they exist. This screen
// used to end with "Pay from the Orders tab", on a tab that had no pay button,
// so every order placed in the app sat unpaid. Closing the payment window now
// leaves the orders waiting in Orders, which does have one.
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
// carries a purchaseKey (see context/CartContext.tsx), sent as that line's
// idempotencyKey, and a retry with the same keys returns the order that already
// exists instead of claiming the stock again. The keys live in the stored cart
// rather than in this component, because a shopper whose request vanished may
// well kill the app before trying again.
//
// THE FEE THE SHOPPER SAW IS SENT WITH THE ORDER
// If a re-price has moved a shop across ₹200 since the bill was drawn, the
// server refuses rather than charge a fee nobody was shown.
//
// THE ADDRESS IS A DOOR, NOT A CITY
// It starts as the default address from the address book, or empty. It used to
// start as the profile's location, which for a shopper is the city they picked,
// so "Nagpur" passed the length check and an order could be placed to it.
//
// THE PIN CODE HAS ITS OWN BOX, because it is what decides whether we go there
// (lib/deliveryArea): the city is only what somebody picked. It is told apart
// from the address on screen and sent as the end of it, which is where the
// server reads and checks it.
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import {
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Alert } from '../../lib/alert';
import { useNavigation } from '@react-navigation/native';
import { BillDetails } from '../../components/BillDetails';
import { DoorSpotField } from '../../components/DoorSpotField';
import { Mono } from '../../components/buyerKit';
import { FadeInImage, PressScale } from '../../components/motion';
import { useAuth } from '../../context/AuthContext';
import { useCart } from '../../context/CartContext';
import { useCartLines } from '../../lib/cartLines';
import { paymentsOff } from '../../lib/retailRules';
import {
  createAddress,
  createRetailPayment,
  fetchAddresses,
  placeRetailOrder,
  updateAddress,
  verifyRetailPayment,
  type RetailPaymentOrder,
} from '../../api/endpoints';
import RazorpayCheckout from '../../components/RazorpayCheckout';
import { errorMessage, mediaUrl } from '../../api/client';
import type { Address } from '../../api/types';
import { cropImageFor } from '../../utils/cropImages';
import { amountLabel, cropNames, soldBy } from '../../lib/fresh';
import { joinPin, pinDigits, splitPin, usePinCheck } from '../../lib/deliveryArea';
import { doorKey, savedSpot, type DoorSpot } from '../../lib/doorSpot';
import { deliveryMorning, formatDeliveryDay } from '../../lib/freshWindow';
import { exactMoney } from '../../lib/format';
import { colors, design, font } from '../../theme';

/** A saved address as this screen writes it: the landmark goes on the end of the line. */
function filledFrom(a: Address): { text: string; pin: string } {
  const at = splitPin(a.line);
  return { text: [at.text, a.landmark].filter(Boolean).join(', '), pin: at.pin };
}

/** Whether this is the saved address that these words, as a doorKey, belong to. */
function isAt(a: Address, city: string, key: string): boolean {
  const line = filledFrom(a);
  return key !== '' && a.city.toLowerCase() === city.toLowerCase() && doorKey(line.text, line.pin) === key;
}

export default function CheckoutScreen() {
  const { t, i18n } = useTranslation();
  const nav = useNavigation<any>();
  const { user } = useAuth();
  const { items, removeMany } = useCart();
  const city = user?.location?.trim() || '';
  // Whose address book this is. Its saves can outlast this screen and the sign-in
  // it was opened with, so each one says who it is for.
  const owner = user?.id;
  const bill = useCartLines(items, city);

  const [placing, setPlacing] = useState(false);
  // Non-null while the payment window is open for what was just placed.
  const [payment, setPayment] = useState<RetailPaymentOrder | null>(null);
  // Which shops failed to order, told after the payment rather than on top of it.
  const failureNote = useRef<string | null>(null);
  // Whether what was just placed has Fresh items, which are due on a known day.
  const placedFresh = useRef(false);
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const { check: pinCheck, recheck: recheckPin } = usePinCheck(pin, city);
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [touched, setTouched] = useState(false);
  // The address book, null until it has loaded.
  const [book, setBook] = useState<Address[] | null>(null);
  // The last one shown, so that the field can say when an edit left it out.
  const [spot, setSpot] = useState<DoorSpot | null>(null);
  // What was saved or removed on this screen, by address. It outranks the book: the
  // answer to an earlier press can arrive after a later one, and a spot somebody
  // removed must not come back with it.
  const [marks, setMarks] = useState<Record<string, DoorSpot | null>>({});
  // The book as the server last gave it, null while that is not known, and the
  // reads and writes waiting for it. One at a time, so that the last thing
  // pressed is also the last thing the server hears.
  const rows = useRef<Address[] | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [locating, setLocating] = useState(false);
  const typing = useRef(false);

  // Never over what they have started typing, and nothing on a failed fetch:
  // the box is there to type in either way.
  useEffect(() => {
    let on = true;
    queue.current = queue.current
      .then(() => fetchAddresses(owner))
      .then((saved) => {
        if (!on) return;
        rows.current = saved;
        setBook(saved);
        const mine = saved.find((a) => a.isDefault && a.city.toLowerCase() === city.toLowerCase());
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

  // An empty basket has nothing to check out, and the cart screen is where the
  // shopper can see that and act on it.
  useEffect(() => {
    if (items.length === 0 && !placing) nav.goBack();
  }, [items.length, placing, nav]);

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
    const first = { label: t('My home'), line: joinPin(written.text, written.pin), city, phone: phoneValid ? phone.trim() : null, spot: where };
    setSpot(next);
    setMarks((all) => ({ ...all, [key]: next }));

    let known = false;
    queue.current = queue.current.then(async () => {
      const list = rows.current ?? await fetchAddresses(owner);
      const row = list.find((a) => isAt(a, city, key));
      known = !!row;
      if (row) {
        const { id, label, line, landmark, phone: rings } = row;
        rows.current = list;
        await updateAddress(id, { label, line, city: row.city, landmark, phone: rings, spot: where }, owner);
      } else if (where && list.length === 0) {
        // Not known again until it answers: a create that fails may have worked.
        rows.current = null;
        const made = await createAddress(first, owner);
        rows.current = [made];
        setBook([made]);
      }
    }).catch((e) => {
      // Signed out, or somebody else is here now: not for them to read about.
      const gone = axios.isAxiosError(e) && [401, 403].includes(e.response?.status ?? 0);
      // An address that could not be made is no loss. One that still holds a
      // spot they changed or removed is.
      if (!gone && (known || !where)) Alert.alert(t('Your saved address was not updated'), errorMessage(e, t('This order is not affected.')));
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

  async function placeOrder() {
    setTouched(true);
    const shops = bill.shops.filter((shop) => shop.orderable.length > 0);
    if (!addressValid || pinCheck.kind === 'incomplete' || !phoneValid || shops.length === 0 || bill.deliveryFee === null) return;

    setPlacing(true);
    if ((await recheckPin()).kind !== 'ok') { setPlacing(false); return; }

    const placedLots: string[] = [];
    const placedOrderIds: string[] = [];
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
        const order = await placeRetailOrder({
          lines: shop.orderable.map((line) => ({
            listingId: line.item.listingId,
            quantity: line.quantity,
            // The LIVE denomination, not the snapshot on line.item taken when
            // the row went into the basket. A seller can re-denominate an
            // active listing while it sits there, and sending the unit is what
            // lets the server refuse the mismatch rather than reading the same
            // number in a different unit. Same reasoning as the web checkout.
            //
            // Non-null on every orderable line: a lot that could not be fetched
            // fails problemWith() and never reaches this loop.
            unit: line.listing!.unit,
            // The line's own key, minted when it was added and re-minted
            // whenever its quantity moved. A failure leaves the shop in the
            // cart carrying them, so pressing Place order again replays THIS
            // order rather than making a second one.
            idempotencyKey: line.item.purchaseKey,
          })),
          deliveryAddress: joinPin(address, pin),
          contactPhone: phone.trim(),
          spot: door ? { lat: door.lat, lng: door.lng } : undefined,
          deliveryFee: shop.deliveryFee ?? undefined,
          handlingFee: shop.handlingFee ?? undefined,
        });
        placedOrderIds.push(order.id);
        if (shop.fresh) placedFresh.current = true;
        placedLots.push(...shop.orderable.map((line) => line.item.listingId));
      } catch (e) {
        if ((e as { response?: { status?: number } })?.response?.status === 409) billStale = true;
        failures.push({
          name: shop.sellerName ?? t('One shop'),
          message: errorMessage(e, t('Could not be ordered')),
        });
      }
    }

    // Only what actually became an order leaves the basket.
    if (placedLots.length > 0) removeMany(placedLots);
    if (billStale) bill.reload();

    if (placedOrderIds.length === 0) {
      setPlacing(false);
      Alert.alert(t('Order not placed'), failures[0]?.message ?? t('Could not place your order'));
      return;
    }

    failureNote.current = failures.length > 0
      ? `${t('{{n}} of {{total}} orders could not be placed.', { n: failures.length, total: placedOrderIds.length + failures.length })}\n` +
        `${failures.map((f) => `${f.name}: ${f.message}`).join('\n')}\n\n${t('Those items are still in your cart.')}`
      : null;

    // One payment for everything that was placed. `placing` stays true: the
    // placed lots have left the basket, and the guard at the top would
    // otherwise send an emptied checkout back to the cart behind the window.
    try {
      setPayment(await createRetailPayment(placedOrderIds));
    } catch (e) {
      finish(t('Order placed'), `${errorMessage(e, t('The payment could not start.'))} ${payLater()}`);
    }
  }

  // What to say about an order that is placed and not paid. Fresh is bought for
  // the orders paid by midnight, so for those the time matters.
  function payLater() {
    return placedFresh.current
      ? t('Pay from Orders before midnight and your Fresh items arrive tomorrow morning.')
      : t('You can pay for it from Orders.');
  }

  // Where every path out of checkout ends: say what happened, then go to
  // Orders, where anything still unpaid has a Pay button.
  function finish(title: string, body: string) {
    const note = failureNote.current;
    Alert.alert(title, note ? `${body}\n\n${note}` : body, [{ text: 'OK', onPress: done }]);
  }

  // Orders is a SIBLING of this screen on the consumer stack, not a tab under
  // it, so navigating to it by name replaces the checkout rather than switching
  // a tab underneath and leaving the shopper staring at the checkout they just
  // finished. `replace`, not `navigate`: backing out of a fresh order list
  // should not return to a checkout for a basket that has already been placed.
  function done() {
    nav.replace('Orders');
  }


  // `placing` matters here, which review caught: a fully successful checkout
  // empties the basket, and returning early on that would unmount this screen
  // before the payment window below it ever mounts. The shopper would be left
  // on a blank screen with orders nobody had asked them to pay for.
  if (items.length === 0 && !placing) return <View style={styles.flex} />;

  const blocked = bill.lines.length - bill.orderable.length;
  // Without the rules there is no honest delivery figure to send, and the
  // server would otherwise work one out that the shopper never saw.
  // No gateway, no order: placing one takes the shop's stock, and an order
  // nobody can pay for would hold it until somebody cancelled.
  const noPayments = paymentsOff(bill.rules);
  const canPlace =
    !bill.loading && bill.orderable.length > 0 && bill.toPay !== null && !placing && !noPayments && !locating;

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior="padding"
      keyboardVerticalOffset={90}
    >
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Mono style={styles.eyebrow}>{t('WHERE SHOULD IT GO?')}</Mono>

          <Text style={styles.label}>{t('Delivery address')}</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            value={address}
            onChangeText={(typed) => { typing.current = true; setAddress(typed); }}
            onBlur={leaveAddress}
            multiline
            placeholder={t('Flat, building, street, area')}
            placeholderTextColor={design.ink3}
          />
          {touched && !addressValid ? (
            <Text style={styles.fieldError}>{t('Enter a full delivery address')}</Text>
          ) : null}

          <Text style={styles.label}>{t('PIN code')}</Text>
          <TextInput
            style={styles.input}
            value={pin}
            onChangeText={(typed) => { typing.current = true; setPin(pinDigits(typed)); }}
            onBlur={() => setTouched(true)}
            keyboardType="number-pad"
            placeholder={t('6 digits')}
            placeholderTextColor={design.ink3}
          />
          {pinCheck.kind === 'elsewhere' ? (
            <Text style={styles.fieldError}>
              {t('{{pin}} is in {{other}}, and this order is for {{city}}. Change your delivery city first.', { pin, other: pinCheck.city, city })}
            </Text>
          ) : pinCheck.kind === 'outside' ? (
            <Text style={styles.fieldError}>
              {t("We don't deliver to {{pin}} yet. This order can go to addresses in {{city}}.", { pin, city })}
            </Text>
          ) : touched && pinCheck.kind === 'incomplete' ? (
            <Text style={styles.fieldError}>{t('Enter the 6-digit PIN code')}</Text>
          ) : null}

          <DoorSpotField
            city={city}
            at={at}
            spot={door ?? spot}
            keptAs={saved?.label}
            onChange={changeSpot}
            onLooking={setLocating}
          />

          <Text style={styles.label}>{t('Phone')}</Text>
          <TextInput
            style={styles.input}
            value={phone}
            onChangeText={setPhone}
            onBlur={() => setTouched(true)}
            keyboardType="phone-pad"
            placeholder="+91-9876543210"
            placeholderTextColor={design.ink3}
          />
          <Text style={touched && !phoneValid ? styles.fieldError : styles.hint}>
            {touched && !phoneValid
              ? t('Enter a valid phone number')
              : t('CropBid uses this to deliver your order. Shops never see it.')}
          </Text>
        </View>

        <View style={styles.card}>
          <Mono style={styles.eyebrow}>
            {bill.orderCount > 1 ? `${t('YOUR ORDERS')} · ${bill.orderCount}` : t('YOUR ORDER')}
          </Mono>

          {/* One block per shop, because each is its own order: what its
              delivery costs is stated here, the last screen before money
              moves, not discovered after. */}
          {bill.shops.map((shop) => (
            <View key={shop.sellerId} style={styles.shop}>
              <View style={styles.shopHead}>
                <Text style={styles.shopName} numberOfLines={1}>{shop.sellerName ?? t('Seller')}</Text>
                {shop.orderable.length > 0 && shop.deliveryFee !== null ? (
                  <Text style={[styles.shopFee, shop.deliveryFee === 0 && styles.shopFeeFree]}>
                    {shop.deliveryFee > 0
                      ? t('Delivery {{fee}}', { fee: exactMoney(shop.deliveryFee, bill.currency) })
                      : t('Free delivery')}
                  </Text>
                ) : null}
              </View>
              {shop.fresh && shop.orderable.length > 0 ? (
                <Text style={styles.shopWhen}>
                  {t('Pay before midnight: arrives {{day}}, in the morning', { day: freshDay() })}
                </Text>
              ) : null}
              {shop.lines.map((line) => {
                const { item } = line;
                const img = (item.image ? mediaUrl(item.image) : null) ?? cropImageFor(item.cropName);
                return (
                  <View
                    key={item.listingId}
                    style={[styles.line, line.problem ? styles.lineDim : null]}
                  >
                    <View style={styles.thumb}>
                      {img ? (
                        <FadeInImage uri={img} style={styles.thumbImg} />
                      ) : (
                        <Text style={styles.thumbEmoji}>{item.fresh?.emoji ?? '🌾'}</Text>
                      )}
                    </View>
                    <View style={styles.lineMain}>
                      <Text style={styles.lineName} numberOfLines={1}>{cropNames(item, i18n.language).name}</Text>
                      <Text style={styles.lineMeta} numberOfLines={1}>
                        {amountLabel(line.quantity, item.unit, item.fresh)} ·{' '}
                        {exactMoney(line.price, item.currency)}/{t(soldBy(item.unit, item.fresh))}
                      </Text>
                      {line.problem ? (
                        <Text style={styles.lineProblem}>{line.problem} {t('Fix it in your cart.')}</Text>
                      ) : null}
                    </View>
                    <Text style={styles.lineAmount}>
                      {line.problem ? '—' : exactMoney(line.lineTotal, item.currency)}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>

        <BillDetails
          itemCount={bill.orderable.length}
          itemsTotal={bill.itemsTotal}
          deliveryFee={bill.deliveryFee}
          shopsPayingDelivery={bill.shopsPayingDelivery}
          handlingFee={bill.handlingFee}
          toPay={bill.toPay}
          currency={bill.currency}
          rules={bill.rules}
          excludedCount={blocked}
          orderCount={bill.orderCount}
          freshOnly={bill.freshOnly}
        />
      </ScrollView>

      <View style={styles.foot}>
        {noPayments ? (
          <Text style={styles.footNote}>
            {t('Online payment is not open yet, so orders cannot be placed. Your basket is saved.')}
          </Text>
        ) : null}
        <PressScale
          onPress={canPlace ? placeOrder : undefined}
          scaleTo={0.98}
          cardStyle={[styles.placeBtn, !canPlace && styles.placeBtnDim]}
        >
          <Text style={styles.placeText}>
            {placing
              ? t('Placing…')
              : noPayments
                ? t('Ordering opens soon')
              : bill.toPay === null
                ? bill.rulesFailed ? t("Couldn't load delivery charges") : t('Checking…')
                : bill.orderCount > 1
                  ? `${t('Place {{n}} orders and pay', { n: bill.orderCount })} · ${exactMoney(bill.toPay, bill.currency)}`
                  : `${t('Place order and pay')} · ${exactMoney(bill.toPay, bill.currency)}`}
          </Text>
        </PressScale>
      </View>

      <RazorpayCheckout<{ id: string; paidAt: string | null }>
        order={payment}
        prefill={{ name: user?.name, email: user?.email ?? undefined, contact: user?.phone ?? undefined }}
        verify={verifyRetailPayment}
        onPaid={() => {
          setPayment(null);
          finish(t('Paid'), placedFresh.current
            ? t('Your Fresh order arrives {{day}}, in the morning.', { day: freshDay() })
            : t('Your order is placed. Follow it in Orders.'));
        }}
        onClose={(err) => {
          setPayment(null);
          finish(t('Order placed'), err ? `${err} ${payLater()}` : payLater());
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: design.bg },
  body: { padding: 14, gap: 14, paddingBottom: 24 },
  card: {
    backgroundColor: design.paper,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: design.line,
    padding: 16,
  },
  eyebrow: { fontSize: 10, letterSpacing: 0.7, color: design.ink3, marginBottom: 10 },
  label: { fontFamily: font.sansSemi, fontSize: 12.5, color: design.ink2, marginTop: 8, marginBottom: 5 },
  input: {
    borderWidth: 1,
    borderColor: design.line,
    borderRadius: 11,
    paddingHorizontal: 13,
    paddingVertical: 12,
    fontFamily: font.sans,
    fontSize: 15,
    color: design.ink,
    backgroundColor: design.bg,
  },
  multiline: { minHeight: 74, textAlignVertical: 'top' },
  fieldError: { fontFamily: font.sansMed, fontSize: 11.5, color: colors.ember, marginTop: 5 },
  hint: { fontFamily: font.sans, fontSize: 11.5, color: design.ink3, marginTop: 5 },

  shop: { marginTop: 4 },
  shopHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 10,
    marginTop: 10,
  },
  shopName: { flex: 1, fontFamily: font.sansBold, fontSize: 13.5, color: design.ink },
  shopFee: { fontFamily: font.monoMed, fontSize: 12, color: design.ink2 },
  shopFeeFree: { color: colors.forest },
  shopWhen: { fontFamily: font.sansMed, fontSize: 12.5, lineHeight: 17, color: colors.forest, marginTop: 4 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 12 },
  lineDim: { opacity: 0.55 },
  thumb: {
    width: 46,
    height: 46,
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: design.paper2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImg: { width: 46, height: 46 },
  thumbEmoji: { fontSize: 19 },
  lineMain: { flex: 1, minWidth: 0 },
  lineName: { fontFamily: font.sansSemi, fontSize: 14, color: design.ink },
  lineMeta: { fontFamily: font.sans, fontSize: 11.5, color: design.ink3, marginTop: 1 },
  lineProblem: { fontFamily: font.sansMed, fontSize: 11.5, color: colors.ember, marginTop: 2 },
  lineAmount: { fontFamily: font.monoSemi, fontSize: 13.5, color: design.ink },

  footNote: { fontFamily: font.sans, fontSize: 12.5, lineHeight: 18, color: design.ink2, marginBottom: 10 },
  foot: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: design.paper,
    borderTopWidth: 1,
    borderTopColor: design.line,
  },
  placeBtn: { backgroundColor: colors.forest, borderRadius: 13, paddingVertical: 15, alignItems: 'center' },
  placeBtnDim: { opacity: 0.5 },
  placeText: { fontFamily: font.sansBold, fontSize: 15, color: colors.textInverse, letterSpacing: 0.2 },
});
