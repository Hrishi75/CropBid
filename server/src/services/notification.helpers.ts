// =============================================================================
// Notification Helpers — Convenience functions to emit notifications
// =============================================================================
// These are called from bid, negotiation, and transaction services
// to send contextual notifications at key lifecycle events.
// =============================================================================

import { createNotification, pushNotification } from './notification.service';
import { prisma } from '../lib/prisma';
import { hasPayoutDetails } from './payoutDetails';
import type { PaymentIssue } from '../generated/prisma/client';

// --- Bid Events ---

export async function notifyNewBid(farmerId: string, bidderName: string, cropName: string, price: number, currency: string, unit: string, listingId: string, bidId: string) {
  await createNotification({
    userId: farmerId,
    type: 'NEW_BID',
    title: `New bid on ${cropName}`,
    message: `${bidderName} offered ${currency} ${price}/${unit}`,
    data: { listingId, bidId },
  });
}

export async function notifyBidAccepted(
  buyerId: string, cropName: string, price: number, currency: string, unit: string, listingId: string, bidId: string,
  deal: { transactionId?: string; freightPaidBy?: string } = {},
) {
  // What happens next depends on who pays for delivery: on a seller-pays deal
  // the buyer can pay now; otherwise they wait for CropBid's delivery quote.
  const next = deal.freightPaidBy === 'SPLIT'
    ? ' Delivery is split 50/50: we will quote it, then you pay the goods and your half together.'
    : deal.freightPaidBy === 'BUYER'
      ? ' You pay the delivery: we will quote it, then you pay the goods and delivery together.'
      : deal.freightPaidBy === 'FARMER'
        ? ' The seller pays the delivery. You can pay now.'
        : '';
  await createNotification({
    userId: buyerId,
    type: 'BID_ACCEPTED',
    title: `Bid accepted!`,
    message: `Your bid on ${cropName} at ${currency} ${price}/${unit} was accepted.${next}`,
    data: { listingId, bidId, ...(deal.transactionId && { transactionId: deal.transactionId }) },
  });
}

export async function notifyBidRejected(buyerId: string, cropName: string, listingId: string, bidId: string) {
  await createNotification({
    userId: buyerId,
    type: 'BID_REJECTED',
    title: `Bid rejected`,
    message: `Your bid on ${cropName} was rejected by the farmer`,
    data: { listingId, bidId },
  });
}

export async function notifyBidCountered(buyerId: string, cropName: string, counterPrice: number, currency: string, unit: string, listingId: string, bidId: string) {
  await createNotification({
    userId: buyerId,
    type: 'BID_COUNTERED',
    title: `Counter offer on ${cropName}`,
    message: `Farmer countered with ${currency} ${counterPrice}/${unit}`,
    data: { listingId, bidId },
  });
}

export async function notifyDirectPurchase(farmerId: string, buyerName: string, cropName: string, quantity: number, unit: string, listingId: string, bidId: string) {
  await createNotification({
    userId: farmerId,
    type: 'DIRECT_PURCHASE',
    title: `${cropName} sold directly`,
    message: `${buyerName} bought ${quantity} ${unit} of your ${cropName} at your listed retail price`,
    data: { listingId, bidId },
  });
}

// --- Buyer Requirement Events ---
// The reverse marketplace. Note which payloads carry `transactionId`: the
// notification dropdown checks for it BEFORE the listing/requirement branches,
// so the two "deal is done" events deep-link both parties straight to the deal.
// The others carry `requirementId` and land on the relevant inbox instead.

// The only requirement notification that goes to someone NOT already in the
// loop. The other four are replies within a conversation the recipient started;
// this one is how a farmer finds out a conversation is available at all.
// Routed to the farmer's feed rather than a detail page, so they land somewhere
// they can act on it — and on the rest of the open demand while they are there.
export async function notifyNewRequirement(
  farmerUserId: string,
  buyerName: string,
  cropName: string,
  quantity: number,
  unit: string,
  price: number,
  currency: string,
  deliveryLocation: string,
  requirementId: string,
) {
  await createNotification({
    userId: farmerUserId,
    type: 'NEW_REQUIREMENT',
    title: `${buyerName} wants ${quantity} ${unit} of ${cropName}`,
    message: `${currency} ${price}/${unit}, delivered to ${deliveryLocation}. Fill it at their price or counter with yours.`,
    data: { requirementId },
  });
}

export async function notifyRequirementOffer(buyerId: string, farmerName: string, cropName: string, price: number, currency: string, unit: string, requirementId: string, offerId: string) {
  await createNotification({
    userId: buyerId,
    type: 'REQUIREMENT_OFFER',
    title: `New offer on your ${cropName} requirement`,
    message: `${farmerName} offered ${currency} ${price}/${unit}`,
    data: { requirementId, offerId },
  });
}

export async function notifyRequirementFilled(buyerId: string, farmerName: string, cropName: string, quantity: number, unit: string, requirementId: string, offerId: string, transactionId: string) {
  await createNotification({
    userId: buyerId,
    type: 'REQUIREMENT_FILLED',
    title: `${cropName} requirement filled`,
    message: `${farmerName} supplied ${quantity} ${unit} at your posted price`,
    data: { requirementId, offerId, transactionId },
  });
}

export async function notifyRequirementOfferAccepted(farmerId: string, cropName: string, price: number, currency: string, unit: string, requirementId: string, offerId: string, transactionId: string) {
  await createNotification({
    userId: farmerId,
    type: 'REQUIREMENT_OFFER_ACCEPTED',
    title: 'Offer accepted!',
    message: `Your offer on ${cropName} at ${currency} ${price}/${unit} was accepted`,
    data: { requirementId, offerId, transactionId },
  });
}

export async function notifyRequirementOfferRejected(farmerId: string, cropName: string, requirementId: string, offerId: string) {
  await createNotification({
    userId: farmerId,
    type: 'REQUIREMENT_OFFER_REJECTED',
    title: 'Offer rejected',
    message: `Your offer on the ${cropName} requirement was rejected by the buyer`,
    data: { requirementId, offerId },
  });
}

export async function notifyRequirementClosed(farmerId: string, cropName: string, requirementId: string, offerId: string) {
  await createNotification({
    userId: farmerId,
    type: 'REQUIREMENT_CLOSED',
    title: `${cropName} requirement closed`,
    message: `The ${cropName} requirement you offered on is no longer open, so your offer has expired`,
    data: { requirementId, offerId },
  });
}

// --- Negotiation Events ---

export async function notifyNegotiationResult(userId: string, cropName: string, outcome: string, finalPrice: number | null, currency: string, unit: string, negotiationId: string) {
  const isDeal = outcome === 'DEAL';
  await createNotification({
    userId,
    type: 'NEGOTIATION_DONE',
    title: isDeal ? `Deal reached on ${cropName}!` : `No deal on ${cropName}`,
    message: isDeal
      ? `AI agents agreed on ${currency} ${finalPrice}/${unit}`
      : `AI agents could not reach an agreement on ${cropName}`,
    data: { negotiationId },
  });
}

// --- Transaction Events ---

export async function notifyDeliveryUpdate(userId: string, cropName: string, status: string, transactionId: string) {
  const labels: Record<string, string> = {
    IN_TRANSIT: 'has been shipped',
    DELIVERED: 'has been delivered',
    CONFIRMED: 'delivery confirmed — payment released',
  };

  await createNotification({
    userId,
    type: 'DELIVERY_UPDATE',
    title: `${cropName} ${labels[status] || status}`,
    message: `Delivery status updated to ${status.replace('_', ' ').toLowerCase()}`,
    data: { transactionId },
  });
}

// The buyer confirmed delivery, so the seller is due. NOT that money was sent:
// it is paid by hand (CLAUDE.md §6), and this used to say it had "been released
// to your account". The type keeps its name for app builds that know it.
// `amount` is null when the seller's share of delivery was never priced.
export async function notifyPaymentReleased(farmerId: string, amount: number | null, currency: string, transactionId: string) {
  await createNotification({
    userId: farmerId,
    type: 'PAYMENT_RELEASED',
    title: 'Delivery confirmed',
    message: amount == null
      ? 'The buyer confirmed delivery. CropBid will confirm the delivery charge and what you are due.'
      : `The buyer confirmed delivery. ${currency} ${amount.toLocaleString('en-IN')} is now due to you.`,
    data: { transactionId },
  });
}

// --- Shipment Events ---

// No carrier name in the message. CropBid arranges the freight and the read
// endpoints strip the haulier's identity for both sides of the deal, so naming
// it here would leak it straight to a lock screen.
// Delivery has been priced on a deal where the buyer pays some of it. The
// buyer is told what to pay (goods plus their share), the seller what comes
// out of their payout. Both open the deal page.
export async function notifyFreightQuoted(
  userId: string,
  side: 'BUYER' | 'SELLER',
  cropName: string,
  share: number,
  buyerTotal: number | null,
  currency: string,
  transactionId: string,
) {
  const money = (n: number) => `${currency} ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  await createNotification({
    userId,
    type: 'FREIGHT_QUOTED',
    title: side === 'BUYER' ? `Delivery priced for ${cropName}: ready to pay` : `Delivery priced for ${cropName}`,
    message: side === 'BUYER'
      ? `Your share of delivery is ${money(share)}. Pay ${money(buyerTotal ?? share)} for the goods and delivery together.`
      : share > 0
        ? `Your share of delivery is ${money(share)}, taken from your payout.`
        : 'The buyer pays the delivery on this deal.',
    data: { transactionId },
  });
}

export async function notifyShipmentBooked(userId: string, cropName: string, pickupDate: string, transactionId: string, shipmentId: string) {
  await createNotification({
    userId,
    type: 'SHIPMENT_BOOKED',
    title: `Transport arranged for ${cropName}`,
    message: `Pickup is scheduled for ${new Date(pickupDate).toLocaleDateString('en-IN')}`,
    data: { transactionId, shipmentId },
  });
}

// `location` is null for the two sides of a deal: the place ops typed can be
// the other party's address (contactVisibility.ts).
export async function notifyShipmentUpdate(userId: string, cropName: string, status: string, location: string | null, shipmentId: string) {
  const labels: Record<string, string> = {
    PICKED_UP: 'picked up',
    IN_TRANSIT: 'in transit',
    OUT_FOR_DELIVERY: 'out for delivery',
    DELIVERED: 'delivered',
    FAILED: 'delivery failed',
  };

  await createNotification({
    userId,
    type: 'SHIPMENT_UPDATE',
    title: `${cropName} — ${labels[status] || status}`,
    message: location ? `Shipment ${labels[status] || status} at ${location}` : `Shipment ${labels[status] || status}`,
    data: { shipmentId, status },
  });
}

// --- Ops (admin) events ---
// CropBid arranges the freight on every deal (CLAUDE.md §2a), so a closed deal
// is work landing on our desk, not just news for the two sides. These fan out
// to every ADMIN account rather than a shared inbox, because notifications hang
// off User and there is no ops-team row to hang one off instead.
//
// Best-effort by design: the caller must not fail a settled deal because a
// notification insert did. The durable queue is the deal itself, surfaced by
// /admin/attention, which reads transactions with no shipment rather than
// reading these rows. So a lost notification costs a ping, never the job.
export async function notifyAdminsDealClosed(
  cropName: string,
  sellerName: string,
  buyerName: string,
  amount: number,
  currency: string,
  transactionId: string,
) {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: { id: true },
  });

  await Promise.all(
    admins.map((admin) =>
      createNotification({
        userId: admin.id,
        type: 'DEAL_NEEDS_TRANSPORT',
        title: `Deal closed — ${cropName} needs transport`,
        message: `${sellerName} → ${buyerName}, ${currency} ${amount.toLocaleString('en-IN')}. Book a carrier.`,
        data: { transactionId },
      }).catch(() => {}),
    ),
  );
}

// A shop order that two different payments both paid for. Only the first
// payment paid it; the second one's share is the shopper's money, taken twice,
// and refunds are manual (CLAUDE.md §6), so a person has to send it back.
// Deliberately carries no transactionId: the admin needs the amount and the
// payment reference, not a trader's order page they cannot open.
export async function notifyAdminsRetailOverpaid(
  buyerName: string,
  amount: number,
  currency: string,
  razorpayPaymentId: string,
  retailPaymentId: string,
) {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: { id: true },
  });

  await Promise.all(
    admins.map((admin) =>
      createNotification({
        userId: admin.id,
        type: 'RETAIL_OVERPAID',
        title: `Refund due: ${buyerName} paid twice`,
        message: `${currency} ${amount.toLocaleString('en-IN')} of Razorpay payment ${razorpayPaymentId} was for orders already paid. Refund it by hand.`,
        data: { retailPaymentId },
      }).catch(() => {}),
    ),
  );
}

// An admin refunded this buyer's deal. The money goes back by hand, so this
// says it is on its way, never that it has arrived.
export async function notifyRefundApproved(
  buyerId: string,
  cropName: string,
  amount: number,
  currency: string,
  transactionId: string,
  withOrderFees = false,
) {
  await createNotification({
    userId: buyerId,
    type: 'REFUND_APPROVED',
    title: 'Refund approved',
    message: `CropBid will send back ${currency} ${amount.toLocaleString('en-IN')} for ${cropName}${withOrderFees ? ', including your order\'s delivery and handling fees' : ''}.`,
    data: { transactionId },
  });
}

// A payment that reached us and paid for nothing, or that we cannot place. The
// capture row is the record (paymentCapture.service); this tells the admins to
// look at it. No payer details: the panel has the payment reference.
export async function notifyAdminsPaymentIssue(
  issue: PaymentIssue,
  amount: number,
  currency: string,
  providerPaymentId: string,
) {
  const why = {
    UNKNOWN_ORDER: 'we cannot tell what it was for',
    DUPLICATE: 'what it was for had already been paid',
    ORDER_CLOSED: 'what it was for had been closed',
    WRONG_AMOUNT: 'it is not the amount we asked for',
  }[issue];
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
  await Promise.all(
    admins.map((admin) =>
      createNotification({
        userId: admin.id,
        type: 'PAYMENT_ISSUE',
        title: 'A payment needs checking',
        message: `${currency} ${amount.toLocaleString('en-IN')} arrived (${providerPaymentId}), but ${why}. Open Money to deal with it.`,
        data: {},
      }).catch(() => {}),
    ),
  );
}

// A shop order called off before dispatch. The other side is told: the shop
// when a shopper cancels, so it stops packing, and the shopper when a shop
// cannot fulfil, with the reason it gave.
export async function notifyRetailOrderCancelled(
  userId: string,
  recipient: 'shopper' | 'shop',
  cancelledBy: 'shopper' | 'shop' | 'cropbid',
  itemCount: number,
  amount: number,
  currency: string,
  reason: string | null,
  retailOrderId: string,
) {
  const items = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
  const money = `${currency} ${amount.toLocaleString('en-IN')}`;
  const why = reason ? ` Reason: ${reason}` : '';
  await createNotification({
    userId,
    type: 'RETAIL_ORDER_CANCELLED',
    title: recipient === 'shopper'
      ? 'Your order was cancelled'
      : cancelledBy === 'cropbid' ? 'Order cancelled by CropBid' : 'Order cancelled by the shopper',
    message: recipient === 'shopper'
      ? `${cancelledBy === 'cropbid' ? 'CropBid' : 'The shop'} cancelled ${items}, ${money}.${why}`
      : `${items}, ${money}. Nothing to pack.${why}`,
    data: { retailOrderId },
  });
}

// A cancelled order whose money is already held. Releasing it back is a manual
// bank transfer (CLAUDE.md §6), so a person has to make it.
export async function notifyAdminsRetailRefundDue(
  buyerName: string,
  amount: number,
  currency: string,
  retailOrderId: string,
  reason: string | null,
) {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: { id: true },
  });

  await Promise.all(
    admins.map((admin) =>
      createNotification({
        userId: admin.id,
        type: 'RETAIL_REFUND_DUE',
        // "was cancelled", not "cancelled": the shop or an admin may have done
        // it, and this used to name the shopper whoever pressed the button.
        title: `Refund due: ${buyerName}'s paid order was cancelled`,
        message: `${currency} ${amount.toLocaleString('en-IN')} is held for an order that is off.${reason ? ` Reason: ${reason}.` : ''} Send it back by hand.`,
        data: { retailOrderId },
      }).catch(() => {}),
    ),
  );
}

// --- Payout details ---

// Money has reached escrow for a seller we cannot pay. Settlement is a manual
// bank transfer (CLAUDE.md §6), so a missing account is not discovered by a
// failed payout: it is discovered by an admin with nothing to type in. This is
// the one nag, and it fires at the only moment it is unarguable, which is when
// the money is actually sitting there.
//
// ONE OPEN NAG AT A TIME. A shop with six orders in a morning would otherwise
// get six identical notifications, which is how a bell stops being read. An
// unread one already saying this is left to do its job; it is marked read when
// the seller acts, and the next order after that asks again.
//
// LOOKING IS NOT CLAIMING, which review caught. Two captures landing together
// both find no unread nag and both write one, and the rule above is then a
// sentence in a comment rather than something the code holds. Each seller's
// check and write therefore happen inside one transaction that takes an
// advisory lock on that seller's nags first, the same pattern and the same
// reasoning as the address book (address.service.lockAddressBook): the row
// being claimed does not exist yet, so there is nothing to SELECT FOR UPDATE.
//
// Per seller rather than one lock for the batch, because two captures for two
// different shops have no reason to wait on each other.
export async function notifySellersMissingPayoutDetails(sellerIds: string[]) {
  const unique = [...new Set(sellerIds)].filter(Boolean);
  if (unique.length === 0) return;

  const profiles = await prisma.farmerProfile.findMany({
    where: { userId: { in: unique } },
    select: { userId: true, payoutUpiId: true, payoutAccountName: true, payoutAccountNumber: true, payoutIfsc: true },
  });

  const unpayable = profiles.filter((p) => !hasPayoutDetails(p)).map((p) => p.userId);
  if (unpayable.length === 0) return;

  await Promise.all(
    unpayable.map(async (userId) => {
      // Best-effort as a whole: a notification must never undo a capture that
      // has already happened at the bank.
      try {
        const claimed = await prisma.$transaction(async (tx) => {
          // $executeRaw, not $queryRaw: the function returns void and Prisma
          // cannot deserialise that.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payoutnag:${userId}`}))`;

          const open = await tx.notification.count({
            where: { userId, type: 'PAYOUT_DETAILS_MISSING', read: false },
          });
          if (open > 0) return null;

          // Written through the client that holds the lock, so the row is
          // visible to whoever is waiting on it the moment they get in.
          return tx.notification.create({
            data: {
              userId,
              type: 'PAYOUT_DETAILS_MISSING',
              title: 'Add your bank or UPI details',
              message: 'A buyer has paid for your order. We need a UPI id or bank account to send your money to.',
            },
          });
        });

        // The push is outside the lock: it is best-effort either way, and the
        // row is the source of truth (notification.service).
        if (claimed) pushNotification(claimed);
      } catch {
        // Swallowed on purpose, as above.
      }
    }),
  );
}

// A restaurant (or any buyer) sent a price back on a seller's offer.
export async function notifyOfferCountered(farmerId: string, cropName: string, price: number, currency: string, unit: string, requirementId: string, offerId: string) {
  await createNotification({
    userId: farmerId,
    type: 'REQUIREMENT_OFFER_COUNTERED',
    title: `The buyer countered on ${cropName}`,
    message: `They would take it at ${currency} ${price}/${unit}. Accept, or send a new price.`,
    data: { requirementId, offerId },
  });
}

// The seller answered the buyer's counter: accepted it, or sent a new price.
export async function notifyCounterAnswered(buyerId: string, farmerName: string, cropName: string, accepted: boolean, price: number, currency: string, unit: string, requirementId: string, offerId: string) {
  await createNotification({
    userId: buyerId,
    type: accepted ? 'REQUIREMENT_COUNTER_ACCEPTED' : 'REQUIREMENT_OFFER',
    title: accepted ? `${farmerName} accepted your price on ${cropName}` : `${farmerName} sent a new price on ${cropName}`,
    message: accepted ? `The deal is made at ${currency} ${price}/${unit}.` : `Now ${currency} ${price}/${unit}. Accept it or counter again.`,
    data: { requirementId, offerId },
  });
}

// A repeating request posted its next copy.
export async function notifyRequirementReposted(buyerId: string, cropName: string, everyDays: number, requirementId: string) {
  await createNotification({
    userId: buyerId,
    type: 'REQUIREMENT_REPOSTED',
    title: `Your ${cropName} request is up again`,
    message: `It repeats every ${everyDays} days. Sellers have been told; offers will arrive under it.`,
    data: { requirementId },
  });
}
