// =============================================================================
// Order Alert Service — one ops email per order placed
// =============================================================================
// Every order on CropBid, whichever door it comes in through, ends up as a
// Transaction created by transaction.service.createTransaction(). This module
// turns that record into an email to config.orderAlertEmail so the platform
// sees the order flow without watching the admin panel.
//
// WHY IT TAKES A BID ID, NOT A TRANSACTION
// createTransaction runs INSIDE the caller's prisma.$transaction, so the row it
// returns isn't committed yet. Alerting from there would email orders that then
// rolled back. Instead each call site fires this AFTER its transaction commits,
// and this module re-reads through the top-level client: if the sale rolled
// back there is no row, and no email goes out. Every call site already holds
// the bid id, and Transaction.bidId is unique, so it's the natural key.
//
// NEVER THROWS. A failed alert must not fail an order that is already real, so
// errors are logged and swallowed here rather than at each call site.
// =============================================================================

import { prisma } from '../lib/prisma';
import { config } from '../config';
import { sendFreshOrderEmail, sendNewOrderEmail } from './email.service';
import { notifyAdminsDealClosed, notifyAdminsFreshOrder } from './notification.helpers';
import { HOUSE_USER_ID } from '../utils/house';
import { istDay, shiftDay } from '../utils/istDay';

// How the order was struck — the platform reads these very differently, so the
// email says which one it was rather than making them all look the same.
export type OrderChannel =
  | 'DIRECT_PURCHASE'
  | 'BID_ACCEPTED'
  | 'AGENT_DEAL'
  | 'AUCTION_WIN'
  | 'REQUIREMENT_FILL'
  | 'SUPPLY_CONTRACT_BATCH';

const CHANNEL_LABEL: Record<OrderChannel, string> = {
  DIRECT_PURCHASE: 'Consumer direct buy (fixed retail price)',
  BID_ACCEPTED: 'Farmer accepted a buyer bid',
  AGENT_DEAL: 'AI agents closed the negotiation',
  AUCTION_WIN: 'Won in a live auction',
  REQUIREMENT_FILL: 'Farmer filled a buyer requirement',
  SUPPLY_CONTRACT_BATCH: 'A batch of a supply contract fell due',
};

export async function alertNewOrder(bidId: string, channel: OrderChannel): Promise<void> {
  try {
    const order = await prisma.transaction.findUnique({
      where: { bidId },
      include: {
        listing: { select: { cropName: true, cropVariety: true, unit: true } },
        bid: { select: { quantity: true, deliveryAddress: true, contactPhone: true } },
        buyer: { select: { name: true, email: true, phone: true } },
        farmer: { select: { name: true, phone: true, location: true } },
      },
    });

    // No row — the sale rolled back after this was queued. Nothing was ordered.
    if (!order) return;

    // Page ops in the app as well as by email. A closed deal is freight we have
    // to arrange (CLAUDE.md §2a), so this is the trigger to book a carrier.
    //
    // It lives here rather than in createTransaction for the reason spelled out
    // at the top of this file: createTransaction runs inside the caller's
    // interactive transaction, so a notification fired there can outlive a
    // rollback and point ops at a booking link for a row that never committed.
    // By this line the order is confirmed committed.
    //
    // Not awaited, and never allowed to throw: the notification must not stop
    // the email, and neither must stop an order that is already real.
    void notifyAdminsDealClosed(
      order.listing.cropName,
      order.farmer.name,
      order.buyer.name,
      order.totalAmount,
      order.currency,
      order.id,
    ).catch((err) => console.error(`Ops deal notification failed for bid ${bidId}:`, err));

    await sendNewOrderEmail(config.orderAlertEmail, {
      // Last 6 characters of the uuid, upper-cased — the same short form the
      // requirement descriptions already quote at people.
      reference: order.id.slice(-6).toUpperCase(),
      channel: CHANNEL_LABEL[channel],
      placedAt: order.createdAt,
      cropName: order.listing.cropName,
      cropVariety: order.listing.cropVariety,
      quantity: order.bid.quantity,
      unit: order.listing.unit,
      pricePerUnit: order.finalPricePerUnit,
      totalAmount: order.totalAmount,
      platformFeeAmount: order.platformFeeAmount,
      currency: order.currency,
      buyerName: order.buyer.name,
      buyerEmail: order.buyer.email || '—',
      // The bid snapshots contact details at order time; the profile is the
      // fallback for paths that never collected them.
      buyerPhone: order.bid.contactPhone || order.buyer.phone,
      deliveryAddress: order.bid.deliveryAddress,
      farmerName: order.farmer.name,
      farmerPhone: order.farmer.phone,
      farmerLocation: order.farmer.location,
      adminUrl: `${config.clientUrl}/admin/transactions`,
    });
  } catch (err) {
    console.error(`Failed to email the new-order alert for bid ${bidId}:`, err);
  }
}

// =============================================================================
// Fresh orders, once they are paid
// =============================================================================
// CropBid sells these itself, so the alert is different in both halves. It
// goes out when the order is PAID, because an unpaid one is not bought at the
// mandi and there is nothing to do about it. And it is one message for the
// order, not one per item: fifteen vegetables are one bag.
export async function alertFreshOrders(retailOrderIds: string[]): Promise<void> {
  try {
    const orders = await prisma.retailOrder.findMany({
      where: { id: { in: retailOrderIds }, sellerId: HOUSE_USER_ID, paidAt: { not: null }, cancelledAt: null },
      include: {
        buyer: { select: { name: true, phone: true } },
        transactions: {
          orderBy: { createdAt: 'asc' },
          select: {
            listing: { select: { cropName: true, location: true } },
            bid: { select: { quantity: true, deliveryAddress: true, contactPhone: true } },
          },
        },
      },
    });
    for (const o of orders) {
      const deliverOn = shiftDay(istDay(o.paidAt!), 1);
      const items = o.transactions.map((t) => `${t.listing.cropName} ${Number(t.bid.quantity.toFixed(3))} kg`).join(', ');
      // Each city is its own round, so the alert says which one it joins.
      const city = o.transactions[0]?.listing.location ?? '';
      void notifyAdminsFreshOrder(o.buyer.name, items, o.totalAmount, deliverOn, city, o.id)
        .catch((err) => console.error(`Fresh order notification failed for ${o.id}:`, err));
      const bid = o.transactions[0]?.bid;
      await sendFreshOrderEmail(config.orderAlertEmail, {
        reference: o.id.slice(-6).toUpperCase(),
        deliverOn,
        city,
        items,
        totalAmount: o.totalAmount,
        buyerName: o.buyer.name,
        buyerPhone: bid?.contactPhone || o.buyer.phone,
        deliveryAddress: bid?.deliveryAddress ?? null,
        adminUrl: `${config.clientUrl}/admin/fresh?day=${deliverOn}&city=${encodeURIComponent(city)}`,
      });
    }
  } catch (err) {
    console.error('Failed to send a Fresh order alert:', err);
  }
}
