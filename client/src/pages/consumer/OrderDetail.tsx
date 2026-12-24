// =============================================================================
// OrderDetail — one order, its payment, and where it has got to
// =============================================================================
// The retail twin of pages/shared/TransactionDetail. That page is a contract
// view: platform fee, farmer net, lot id, audit log, book-transport. A shopper
// needs none of it — they need to pay, to watch it move, and to say it arrived.
//
// The two things that DO carry over are the ones with money attached, and they
// are deliberately the same calls the B2B page makes so there is one payment
// path on the client:
//   POST /payments/order + /payments/verify  → escrow (lib/razorpay)
//   PATCH /transactions/:id/delivery         → CONFIRMED, which releases escrow
//                                              to the seller and lifts both
//                                              trust scores by 2
//
// A LOT IS PAID FOR WITH ITS SHOP. Everything bought from one shop is one
// order with one delivery fee, so paying from any of its lots pays the whole
// shop order: the server answers /payments/order for a lot with the shop
// order's amount. The button says the full amount and what it covers, since a
// ₹60 lot with a ₹130 Pay button would otherwise read as an overcharge.
// =============================================================================

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, Link } from 'react-router-dom';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { Button } from '../../components/ui/Button';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import { Skeleton } from '../../components/ui/Skeleton';
import { ArrowIcon } from '../../components/ui/Brand';
import { useAuth } from '../../context/AuthContext';
import { formatExact as formatCurrency } from '../../utils/currency';
import { cropImageFor } from '../../utils/cropImages';
import { formatWeight, pricePerKg, toKg } from '../../utils/units';
import { sellerDisplayName } from '../../utils/partner';
import { laneMeta } from '../../utils/delivery';
import { cropNames, soldBy } from '../../utils/fresh';
import { deliveryMorning, formatDeliveryDay } from '../../utils/freshWindow';
import { cropbidWhatsAppHref } from '../../content/support';
import { ORDER_STAGE, freshDueOn } from './orderStage';
import api from '../../lib/axios';
import { openCheckout } from '../../lib/razorpay';
import toast from 'react-hot-toast';
import type { Transaction } from '../../types';

// What the shopper sees of the journey. The underlying column has a PENDING
// state that means "paid, grower hasn't shipped yet" — "Preparing" says that
// in a way that doesn't read as an error.
const STEPS: { key: string; label: string }[] = [
  { key: 'PENDING', label: 'Preparing' },
  { key: 'IN_TRANSIT', label: 'On the way' },
  { key: 'DELIVERED', label: 'Delivered' },
  { key: 'CONFIRMED', label: 'Confirmed' },
];

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: 13, gap: 8 }}>
      <span className="cb-mono cb-tiny" style={{ color: 'var(--cb-ink-3)' }}>{label}</span>
      <span style={{ color: 'var(--cb-ink)', textAlign: 'right' }}>{value}</span>
    </div>
  );
}

export function OrderDetail() {
  const { i18n } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [order, setOrder] = useState<Transaction | null>(null);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    api.get(`/transactions/${id}`)
      .then(({ data }) => setOrder(data))
      .catch(() => setOrder(null))
      .finally(() => setLoading(false));
  }, [id]);

  // Re-read after a payment rather than trusting its response: a shop order's
  // payment answers with the shop order, not with this lot.
  async function refresh() {
    try {
      const { data } = await api.get(`/transactions/${id}`);
      setOrder(data);
    } catch {
      // The payment went through either way; the page catches up on reload.
    }
  }

  async function handlePay() {
    if (!order) return;
    setPaying(true);
    try {
      const { data: rzp } = await api.post('/payments/order', { transactionId: order.id });

      await openCheckout({
        key: rzp.keyId,
        amount: rzp.amount,
        currency: rzp.currency,
        order_id: rzp.orderId,
        name: 'CropBid',
        description: order.retailOrder && order.retailOrder._count.transactions > 1
          ? `${order.retailOrder._count.transactions} items, CropBid`
          : `${order.listing?.cropName ?? 'Order'}, CropBid`,
        prefill: {
          name: user?.name,
          email: user?.email ?? undefined,
          contact: user?.phone ?? undefined,
        },
        theme: { color: '#2f6b3a' },
        handler: async (resp) => {
          try {
            await api.post('/payments/verify', resp);
            await refresh();
            toast.success(order.listing?.fresh
              ? `Paid. Your Fresh order arrives ${formatDeliveryDay(deliveryMorning(new Date()), i18n.language)}, in the morning.`
              : 'Paid. Your order is placed.');
          } catch (err: any) {
            toast.error(err.response?.data?.message || 'Payment verification failed');
          } finally {
            setPaying(false);
          }
        },
        modal: { ondismiss: () => setPaying(false) },
      });
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not start payment');
      setPaying(false);
    }
  }

  // Cancelling is per SHOP ORDER, not per item: it is one delivery with one
  // fee, and half of it is not something the rest of the system can price. The
  // confirm text says so, because this page is showing one item of it.
  async function handleCancel() {
    if (!order?.retailOrder) return;
    setCancelling(true);
    try {
      await api.post(`/retail-orders/${order.retailOrder.id}/cancel`);
      await refresh();
      toast.success('Order cancelled');
      setAskCancel(false);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not cancel this order');
    } finally {
      setCancelling(false);
    }
  }

  async function handleConfirm() {
    setConfirming(true);
    try {
      await api.patch(`/transactions/${id}/delivery`, { status: 'CONFIRMED' });
      await refresh();
      toast.success('Thanks for confirming');
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not confirm the delivery');
    } finally {
      setConfirming(false);
    }
  }

  if (loading) {
    return (
      <DashboardLayout>
        <Skeleton height={32} width={200} />
        <div style={{ marginTop: 16 }}><Skeleton height={320} /></div>
      </DashboardLayout>
    );
  }

  if (!order) {
    return (
      <DashboardLayout>
        <div className="cb-card" style={{ textAlign: 'center', padding: 32 }}>
          <p className="cb-body">We couldn't find that order.</p>
          <Link to="/orders" className="cb-btn cb-btn-primary" style={{ marginTop: 16 }}>Back to orders</Link>
        </div>
      </DashboardLayout>
    );
  }

  // The shop order this lot was bought in, when it has one. Orders placed
  // before shop orders existed are paid for on their own, as they always were.
  const shopOrder = order.retailOrder ?? null;
  const payAmount = shopOrder ? shopOrder.totalAmount : order.totalAmount;
  // CropBid's own item: CropBid is the seller, so there is nobody else to name.
  const fresh = order.listing?.fresh ?? null;
  const dueOn = freshDueOn(order, i18n.language);
  const itemName = order.listing ? cropNames(order.listing, i18n.language).name : null;
  const stage = ORDER_STAGE(order, dueOn);
  // Orders come back in the lot's unit. The shopper bought kilograms, so that
  // is what the receipt shows, price included.
  const orderedKg = order.listing?.unit ? toKg(order.bid?.quantity ?? 0, order.listing.unit) : null;
  const perKg = order.listing?.unit && order.finalPricePerUnit != null
    ? pricePerKg(order.finalPricePerUnit, order.listing.unit)
    : null;
  // Who sold it, and therefore when it comes. Falls back to the transaction's
  // own farmer relation, which is the person rather than the shop, so an order
  // predating shop identity still names someone.
  const sellerType = order.listing?.farmer?.sellerType;
  const seller = sellerDisplayName(order.listing?.farmer) ?? order.farmer?.name ?? null;
  const lane = laneMeta(sellerType);
  const image = order.listing?.images?.[0] || cropImageFor(order.listing?.cropName ?? '');
  const stepIndex = STEPS.findIndex((s) => s.key === order.deliveryStatus);
  const cancelled = order.deliveryStatus === 'CANCELLED';
  const awaitingPayment = !cancelled && order.paymentStatus === 'AWAITING_PAYMENT';
  const canConfirm = order.deliveryStatus === 'DELIVERED';
  // Until the shop marks it on the way. After that the produce has been picked
  // for this order, which is what /terms says and what the server enforces.
  const canCancel = !cancelled && shopOrder != null && order.deliveryStatus === 'PENDING';
  // Who called it off: the shopper reading this, the shop, or CropBid. Admins
  // can cancel too, so "anyone but me" would blame the shop for their doing.
  const cancelledBy = shopOrder?.cancelledById == null ? null
    : shopOrder.cancelledById === user?.id ? 'you'
      : shopOrder.cancelledById === shopOrder.sellerId ? 'shop'
        : 'cropbid';
  const itemsInOrder = shopOrder?._count.transactions ?? 1;
  // A cancelled order was either never charged or is being refunded, so
  // neither "To pay" nor "Paid" is true of it.
  const totalLabel = cancelled
    ? (order.paymentStatus === 'REFUNDED' ? 'Refunding' : 'Order total')
    : awaitingPayment ? 'To pay' : 'Paid';

  return (
    <DashboardLayout>
      <div className="cb-page-eyebrow">
        <Link to="/orders" style={{ color: 'inherit', textDecoration: 'none' }}>← Orders</Link>
        {' · '}#{order.id.slice(-6).toUpperCase()}
      </div>

      <div className="cb-card" style={{ marginTop: 16, display: 'flex', gap: 16, alignItems: 'center' }}>
        <div style={{ width: 72, height: 72, borderRadius: 8, overflow: 'hidden', background: 'var(--cb-paper-2)', flexShrink: 0 }}>
          {image
            ? <img src={image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', fontSize: 30 }}>{fresh?.emoji ?? '🌾'}</div>}
        </div>
        <div style={{ flex: 1 }}>
          <h1 className="cb-h3" style={{ fontSize: 20 }}>
            {itemName}
            {order.listing?.cropVariety && <span className="cb-italic" style={{ marginLeft: 8 }}>· {order.listing.cropVariety}</span>}
          </h1>
          <div className="cb-small" style={{ marginTop: 2 }}>
            {orderedKg != null ? formatWeight(orderedKg, fresh?.liquid) : ''} · {formatCurrency(order.totalAmount, order.currency)}
          </div>
          <div className="cb-tiny" style={{ color: stage.color, marginTop: 4 }}>● {stage.label}</div>
        </div>
      </div>

      {cancelled && (
        <div className="cb-card" style={{ marginTop: 16 }}>
          <div className="cb-eyebrow" style={{ marginBottom: 6 }}>Cancelled</div>
          <p className="cb-small" style={{ color: 'var(--cb-ink-3)' }}>
            {cancelledBy === 'shop' ? `${seller ?? 'The shop'} cancelled this order.`
              : cancelledBy === 'cropbid' ? 'CropBid cancelled this order.'
                : 'You cancelled this order.'}
            {shopOrder?.cancelReason ? ` Reason: ${shopOrder.cancelReason}.` : ''}
            {order.paymentStatus === 'REFUNDED'
              ? ' You had paid, so the money is coming back to you. We make that transfer by hand, so allow a few working days.'
              : ' Nothing was charged.'}
          </p>
        </div>
      )}

      {/* The one thing to do next, if there is one — full width, hard to miss. */}
      {(awaitingPayment || canConfirm) && (
        <div className="cb-card" style={{ marginTop: 16 }}>
          {awaitingPayment ? (
            <>
              <div className="cb-eyebrow" style={{ marginBottom: 6 }}>Payment</div>
              <p className="cb-small" style={{ color: 'var(--cb-ink-3)', marginBottom: 14 }}>
                {shopOrder && (
                  <>
                    {shopOrder._count.transactions > 1
                      ? `This pays for all ${shopOrder._count.transactions} items from ${seller ?? 'this shop'}`
                      : 'This pays for this item'}
                    {shopOrder.deliveryFee > 0
                      ? `, plus ${formatCurrency(shopOrder.deliveryFee, shopOrder.currency)} delivery`
                      : ', with free delivery'}
                    {(shopOrder.handlingFee ?? 0) > 0
                      ? ` and a ${formatCurrency(shopOrder.handlingFee!, shopOrder.currency)} handling fee. `
                      : '. '}
                  </>
                )}
                {fresh
                  ? 'Paid before midnight, it arrives tomorrow morning.'
                  : 'CropBid holds your money until you confirm the order arrived.'}
              </p>
              <Button size="lg" style={{ width: '100%' }} loading={paying} onClick={handlePay}>
                Pay {formatCurrency(payAmount, order.currency)}
                <ArrowIcon />
              </Button>
            </>
          ) : (
            <>
              <div className="cb-eyebrow" style={{ marginBottom: 6 }}>Did it arrive?</div>
              <p className="cb-small" style={{ color: 'var(--cb-ink-3)', marginBottom: 14 }}>
                {fresh
                  ? 'Confirm once you have it.'
                  : 'Confirming tells CropBid the seller can be paid for this item. Only do this once you have the goods.'}
              </p>
              <Button size="lg" style={{ width: '100%' }} loading={confirming} onClick={handleConfirm}>
                Yes, it arrived
                <ArrowIcon />
              </Button>
            </>
          )}
        </div>
      )}

      {canCancel && (
        <div className="cb-card" style={{ marginTop: 16, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontWeight: 500 }}>Changed your mind?</div>
            <div className="cb-tiny" style={{ color: 'var(--cb-ink-3)', marginTop: 2 }}>
              You can cancel until {fresh ? 'it is' : `${seller ?? 'the shop'} marks it`} on the way.
            </div>
          </div>
          <Button variant="ghost" onClick={() => setAskCancel(true)}>Cancel order</Button>
        </div>
      )}

      <ConfirmModal
        open={askCancel}
        title="Cancel this order?"
        message={itemsInOrder > 1
          ? `This cancels all ${itemsInOrder} items from ${seller ?? 'this shop'}, not just this one: they are one delivery.${order.paymentStatus === 'ESCROW' ? ' You have paid, so the money comes back to you by hand over a few working days.' : ''}`
          : `${fresh ? 'We take it off the morning round.' : `${seller ?? 'The shop'} will be told, and the stock goes back on their shelf.`}${order.paymentStatus === 'ESCROW' ? ' You have paid, so the money comes back to you by hand over a few working days.' : ''}`}
        confirmLabel="Yes, cancel it"
        cancelLabel="Keep it"
        loading={cancelling}
        onConfirm={handleCancel}
        onCancel={() => setAskCancel(false)}
      />

      {!cancelled && (
      <div className="cb-card" style={{ marginTop: 16 }}>
        <div className="cb-eyebrow" style={{ marginBottom: 18 }}>Tracking</div>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {STEPS.map((step, i) => {
            const done = i < stepIndex;
            const current = i === stepIndex;
            const color = done ? 'var(--cb-forest)' : current ? 'var(--cb-ember)' : 'var(--cb-line)';
            return (
              <div key={step.key} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', position: 'relative' }}>
                {i > 0 && (
                  <div style={{ position: 'absolute', top: 6, left: '-50%', right: '50%', height: 1, background: done || current ? 'var(--cb-forest)' : 'var(--cb-line)' }} />
                )}
                <div style={{ width: 12, height: 12, borderRadius: 999, background: done ? 'var(--cb-forest)' : current ? 'var(--cb-ember)' : 'transparent', border: `1px solid ${color}`, position: 'relative', zIndex: 1 }} />
                <span className="cb-mono cb-tiny" style={{ marginTop: 6, color, fontSize: 10 }}>{step.label}</span>
              </div>
            );
          })}
        </div>
      </div>
      )}

      <div className="cn-pair" style={{ marginTop: 16 }}>
        <div className="cb-card">
          <div className="cb-eyebrow" style={{ marginBottom: 10 }}>Summary</div>
          <Row label="Item" value={itemName} />
          <Row label="Quantity" value={orderedKg != null ? formatWeight(orderedKg, fresh?.liquid) : '—'} />
          <Row label="Price" value={<span className="cb-mono">{perKg != null ? `${formatCurrency(perKg, order.currency)}/${soldBy(fresh)}` : '—'}</span>} />
          {shopOrder ? (
            <div style={{ paddingTop: 10, marginTop: 6, borderTop: '1px solid var(--cb-line)' }}>
              <Row label="This item" value={<span className="cb-mono">{formatCurrency(order.totalAmount, order.currency)}</span>} />
              {shopOrder._count.transactions > 1 && (
                <Row
                  label={`All ${shopOrder._count.transactions} items`}
                  value={<span className="cb-mono">{formatCurrency(shopOrder.itemsTotal, shopOrder.currency)}</span>}
                />
              )}
              <Row
                label="Delivery"
                value={<span className="cb-mono">{shopOrder.deliveryFee > 0 ? formatCurrency(shopOrder.deliveryFee, shopOrder.currency) : 'Free'}</span>}
              />
              {(shopOrder.handlingFee ?? 0) > 0 && (
                <Row
                  label="Handling fee"
                  value={<span className="cb-mono">{formatCurrency(shopOrder.handlingFee!, shopOrder.currency)}</span>}
                />
              )}
              <Row
                label={totalLabel}
                value={<span className="cb-mono" style={{ fontWeight: 600 }}>{formatCurrency(shopOrder.totalAmount, shopOrder.currency)}</span>}
              />
            </div>
          ) : (
            <div style={{ paddingTop: 10, marginTop: 6, borderTop: '1px solid var(--cb-line)' }}>
              <Row
                label={totalLabel}
                value={<span className="cb-mono" style={{ fontWeight: 600 }}>{formatCurrency(order.totalAmount, order.currency)}</span>}
              />
            </div>
          )}
          <Row label="Ordered" value={new Date(order.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} />
        </div>

        <div className="cb-card">
          <div className="cb-eyebrow" style={{ marginBottom: 10 }}>Delivery</div>
          {order.bid?.deliveryAddress && <Row label="To" value={order.bid.deliveryAddress} />}
          {order.bid?.contactPhone && <Row label="Phone" value={order.bid.contactPhone} />}
          {!fresh && <Row label="From" value={`${order.listing?.location ?? ''}${order.listing?.state ? `, ${order.listing.state}` : ''}`} />}
          {/* "Grown by" is right for a farm and wrong for a shop, which did not
              grow anything. The label follows the seller, and the name is the
              shop's trading one so it matches the shelf the order came off. */}
          {seller && <Row label={fresh || sellerType !== 'FARMER' ? 'Sold by' : 'Grown by'} value={seller} />}
          {/* A lane's promise is read from the day an order is paid for, so a
              Fresh order names that morning, and nothing once it has passed. */}
          {fresh
            ? dueOn && !cancelled && <Row label="Delivery" value={`${dueOn}, in the morning`} />
            : <Row label="Delivery" value={<span style={{ color: lane.color }}>{lane.promise}</span>} />}
          {/* CropBid sold it, so CropBid is who to tell. */}
          {fresh && shopOrder && !awaitingPayment && !cancelled && (
            <a
              className="cb-small"
              style={{ display: 'inline-block', marginTop: 10, color: 'var(--cb-forest)', fontWeight: 600 }}
              href={cropbidWhatsAppHref(`Hi CropBid, about order ${shopOrder.id.slice(-6).toUpperCase()}: `)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Something not right? WhatsApp CropBid
            </a>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
