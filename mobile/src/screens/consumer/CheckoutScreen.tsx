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
// WHY THE ADDRESS AND PHONE ARE COLLECTED HERE
// The API treats both as optional and falls back to the buyer's profile, but
// bid.service then REFUSES a retail order that ends up with neither. Asking
// here, prefilled from the profile, means that error never fires.
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Alert } from '../../lib/alert';
import { useNavigation } from '@react-navigation/native';
import { BillDetails } from '../../components/BillDetails';
import { Mono } from '../../components/buyerKit';
import { FadeInImage, PressScale } from '../../components/motion';
import { useAuth } from '../../context/AuthContext';
import { useCart } from '../../context/CartContext';
import { useCartLines } from '../../lib/cartLines';
import { paymentsOff } from '../../lib/retailRules';
import {
  createRetailPayment,
  placeRetailOrder,
  verifyRetailPayment,
  type RetailPaymentOrder,
} from '../../api/endpoints';
import RazorpayCheckout from '../../components/RazorpayCheckout';
import { errorMessage, mediaUrl } from '../../api/client';
import { cropImageFor } from '../../utils/cropImages';
import { money, unitLabel } from '../../lib/format';
import { colors, design, font } from '../../theme';

export default function CheckoutScreen() {
  const { t } = useTranslation();
  const nav = useNavigation<any>();
  const { user } = useAuth();
  const { items, removeMany } = useCart();
  const city = user?.location?.trim() || '';
  const bill = useCartLines(items, city);

  const [placing, setPlacing] = useState(false);
  // Non-null while the payment window is open for what was just placed.
  const [payment, setPayment] = useState<RetailPaymentOrder | null>(null);
  // Which shops failed to order, told after the payment rather than on top of it.
  const failureNote = useRef<string | null>(null);
  const [address, setAddress] = useState(user?.location ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [touched, setTouched] = useState(false);

  // An empty basket has nothing to check out, and the cart screen is where the
  // shopper can see that and act on it.
  useEffect(() => {
    if (items.length === 0 && !placing) nav.goBack();
  }, [items.length, placing, nav]);

  const addressValid = address.trim().length >= 6;
  // Same shape the signup form enforces, for the same reason: a delivery phone
  // that can't be dialled is worse than no order.
  const phoneValid =
    /^[+0-9][0-9\s\-()]*$/.test(phone.trim())
    && phone.trim().length <= 20
    && phone.replace(/[^0-9]/g, '').length >= 7;

  async function placeOrder() {
    setTouched(true);
    const shops = bill.shops.filter((shop) => shop.orderable.length > 0);
    if (!addressValid || !phoneValid || shops.length === 0 || bill.deliveryFee === null) return;

    setPlacing(true);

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
          deliveryAddress: address.trim(),
          contactPhone: phone.trim(),
          deliveryFee: shop.deliveryFee ?? undefined,
          handlingFee: shop.handlingFee ?? undefined,
        });
        placedOrderIds.push(order.id);
        placedLots.push(...shop.orderable.map((line) => line.item.listingId));
      } catch (e) {
        if ((e as { response?: { status?: number } })?.response?.status === 409) billStale = true;
        failures.push({
          name: shop.sellerName ?? 'One shop',
          message: errorMessage(e, 'Could not be ordered'),
        });
      }
    }

    // Only what actually became an order leaves the basket.
    if (placedLots.length > 0) removeMany(placedLots);
    if (billStale) bill.reload();

    if (placedOrderIds.length === 0) {
      setPlacing(false);
      Alert.alert('Order not placed', failures[0]?.message ?? 'Could not place your order');
      return;
    }

    failureNote.current = failures.length > 0
      ? `${failures.length} of ${placedOrderIds.length + failures.length} shops could not be ordered.\n` +
        `${failures.map((f) => `${f.name}: ${f.message}`).join('\n')}\n\nThose items are still in your cart.`
      : null;

    // One payment for everything that was placed. `placing` stays true: the
    // placed lots have left the basket, and the guard at the top would
    // otherwise send an emptied checkout back to the cart behind the window.
    try {
      setPayment(await createRetailPayment(placedOrderIds));
    } catch (e) {
      finish('Order placed', `${errorMessage(e, 'Could not start the payment.')} You can pay from Orders.`);
    }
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
    !bill.loading && bill.orderable.length > 0 && bill.toPay !== null && !placing && !noPayments;

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
    >
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Mono style={styles.eyebrow}>{t('WHERE SHOULD IT GO?')}</Mono>

          <Text style={styles.label}>{t('Delivery address')}</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            value={address}
            onChangeText={setAddress}
            onBlur={() => setTouched(true)}
            multiline
            placeholder="Flat / street, area, city, PIN"
            placeholderTextColor={design.ink3}
          />
          {touched && !addressValid ? (
            <Text style={styles.fieldError}>{t('Enter a full delivery address')}</Text>
          ) : null}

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
            {bill.orderCount > 1 ? `YOUR ORDERS · ${bill.orderCount}` : 'YOUR ORDER'}
          </Mono>

          {/* One block per shop, because each is its own order: what its
              delivery costs is stated here, the last screen before money
              moves, not discovered after. */}
          {bill.shops.map((shop) => (
            <View key={shop.sellerId} style={styles.shop}>
              <View style={styles.shopHead}>
                <Text style={styles.shopName} numberOfLines={1}>{shop.sellerName ?? 'Seller'}</Text>
                {shop.orderable.length > 0 && shop.deliveryFee !== null ? (
                  <Text style={[styles.shopFee, shop.deliveryFee === 0 && styles.shopFeeFree]}>
                    Delivery {shop.deliveryFee > 0 ? money(shop.deliveryFee, bill.currency) : 'free'}
                  </Text>
                ) : null}
              </View>
              {shop.lines.map((line) => {
                const unit = unitLabel(line.item.unit);
                const img = (line.item.image ? mediaUrl(line.item.image) : null)
                  ?? cropImageFor(line.item.cropName);
                return (
                  <View
                    key={line.item.listingId}
                    style={[styles.line, line.problem ? styles.lineDim : null]}
                  >
                    <View style={styles.thumb}>
                      {img ? (
                        <FadeInImage uri={img} style={styles.thumbImg} />
                      ) : (
                        <Text style={styles.thumbEmoji}>🌾</Text>
                      )}
                    </View>
                    <View style={styles.lineMain}>
                      <Text style={styles.lineName} numberOfLines={1}>{line.item.cropName}</Text>
                      <Text style={styles.lineMeta} numberOfLines={1}>
                        {line.quantity.toLocaleString('en-IN', { maximumFractionDigits: 6 })} {unit} ·{' '}
                        {money(line.price, line.item.currency)}/{unit}
                      </Text>
                      {line.problem ? (
                        <Text style={styles.lineProblem}>{line.problem} Fix it in your cart.</Text>
                      ) : null}
                    </View>
                    <Text style={styles.lineAmount}>
                      {line.problem ? '—' : money(line.lineTotal, line.item.currency)}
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
              ? 'Placing…'
              : noPayments
                ? t('Ordering opens soon')
              : bill.toPay === null
                ? bill.rulesFailed ? "Couldn't load delivery charges" : 'Checking…'
                : bill.orderCount > 1
                  ? `Place ${bill.orderCount} orders and pay · ${money(bill.toPay, bill.currency)}`
                  : `Place order and pay · ${money(bill.toPay, bill.currency)}`}
          </Text>
        </PressScale>
      </View>

      <RazorpayCheckout<{ id: string; paidAt: string | null }>
        order={payment}
        prefill={{ name: user?.name, email: user?.email ?? undefined, contact: user?.phone ?? undefined }}
        verify={verifyRetailPayment}
        onPaid={() => {
          setPayment(null);
          finish('Paid', 'Your order is on its way.');
        }}
        onClose={(err) => {
          setPayment(null);
          finish('Order placed', err ? `${err} You can pay from Orders.` : 'You can pay for it from Orders.');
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
