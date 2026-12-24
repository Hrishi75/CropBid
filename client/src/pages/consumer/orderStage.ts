// =============================================================================
// orderStage — one order's state, in shopper language
// =============================================================================
// A Transaction carries TWO independent status columns (paymentStatus and
// deliveryStatus) because the B2B side genuinely needs to see both. A shopper
// wants one answer to "where is my order?", so this folds the pair into a
// single stage, and names the one thing they can act on right now.
//
// Payment is checked BEFORE delivery on purpose: an unpaid order is stuck no
// matter what its delivery column says, so "Pay now" has to win.
//
// Shared by MyOrders (the card) and OrderDetail (the header), so the list and
// the page can never disagree about what state an order is in.
// =============================================================================

import type { Transaction } from '../../types';
import { deliveryMorning, formatDeliveryDay, morningPassed } from '../../utils/freshWindow';

export interface OrderStage {
  label: string;
  color: string;
  // What the shopper can do next, if anything. Null means "wait" — the ball is
  // with the seller or with CropBid.
  action: string | null;
}

/**
 * The morning a paid Fresh order is due, as a day to look for. Null once that
 * morning has gone by: the order then says only what is known, that it is
 * still being packed.
 */
export function freshDueOn(order: Transaction, lang: string): string | null {
  const paidAt = order.listing?.fresh && order.retailOrder?.paidAt ? new Date(order.retailOrder.paidAt) : null;
  if (!paidAt || morningPassed(paidAt, new Date())) return null;
  return formatDeliveryDay(deliveryMorning(paidAt), lang);
}

/** `dueOn` is freshDueOn's answer, where the caller has a language to give it. */
export function ORDER_STAGE(order: Transaction, dueOn: string | null = null): OrderStage {
  // Cancelled wins over everything: an order nobody is sending has no delivery
  // stage worth reading, and its payment line is either "never taken" or
  // "coming back".
  if (order.deliveryStatus === 'CANCELLED') {
    return {
      label: order.paymentStatus === 'REFUNDED' ? 'Cancelled, refund on its way' : 'Cancelled',
      color: 'var(--cb-ink-3)',
      action: null,
    };
  }
  if (order.paymentStatus === 'CANCELLED') {
    return { label: 'Cancelled', color: 'var(--cb-ink-3)', action: null };
  }
  if (order.paymentStatus === 'REFUNDED') {
    return { label: 'Refunded', color: 'var(--cb-ink-3)', action: null };
  }
  if (order.paymentStatus === 'AWAITING_PAYMENT') {
    return { label: 'Payment due', color: 'var(--cb-ember)', action: 'Pay now' };
  }

  switch (order.deliveryStatus) {
    case 'PENDING':
      return { label: dueOn ? `Arrives ${dueOn}, in the morning` : 'Preparing your order', color: 'var(--cb-wheat)', action: null };
    case 'IN_TRANSIT':
      return { label: 'On the way', color: 'var(--cb-wheat)', action: null };
    case 'DELIVERED':
      // The step that marks a seller due their money, so it is worth nudging.
      return { label: 'Delivered. Tell us it arrived', color: 'var(--cb-ember)', action: 'Confirm' };
    case 'CONFIRMED':
      return { label: 'Completed', color: 'var(--cb-forest)', action: null };
    default:
      return { label: order.deliveryStatus, color: 'var(--cb-ink-3)', action: null };
  }
}
