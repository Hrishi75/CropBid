// =============================================================================
// Money: what ops have to deal with by hand
// =============================================================================
// Two queues, both read from records rather than from notifications, so a
// missed ping cannot lose either:
//
//   1. PAYMENTS TO CHECK. Captures that paid for nothing, or only part of what
//      they covered (paymentCapture.service). Resolving one records what was
//      done. It sends nothing: refunds are made by hand (CLAUDE.md §6).
//
//   2. SELLERS TO PAY. RELEASED means the seller is due, not that they were
//      paid. A released deal stays here until an admin records the payment, or
//      that nothing is owed. Recording it moves no money either. Deals released
//      before this existed are here too and may already have been paid, so the
//      bank is checked first; nothing here assumes they are owed.
//
// Both write their audit row in the same transaction, not through recordAudit,
// which swallows its failures. These rows are how we know who said a seller
// was paid.
// =============================================================================

import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { SELLER_UNPAID } from '../utils/sellerUnpaid';
import { hasPayoutDetails } from './payoutDetails';
import { toPaise } from './paymentCapture.service';
import { freightSummary } from './transaction.service';

const PAGE_SIZE = 25;

const OPEN_ISSUE = { issue: { not: null }, resolvedAt: null } as const;

function pageOf(page: number) {
  const current = Number.isFinite(page) ? Math.min(Math.max(Math.trunc(page), 1), 10_000) : 1;
  return { current, skip: (current - 1) * PAGE_SIZE, take: PAGE_SIZE };
}

const pagination = (page: number, total: number) => ({
  page, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
});

export function countPaymentIssues() {
  return prisma.paymentCapture.count({ where: OPEN_ISSUE });
}

export function countSellersToPay() {
  return prisma.transaction.count({ where: SELLER_UNPAID });
}

/** Payments to check, oldest first. */
export async function listPaymentIssues(page = 1) {
  const { current, skip, take } = pageOf(page);
  const [rows, total] = await Promise.all([
    prisma.paymentCapture.findMany({
      where: OPEN_ISSUE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip,
      take,
      include: {
        transaction: { select: { id: true, listing: { select: { cropName: true } }, buyer: { select: { name: true } } } },
        retailPayment: { select: { id: true, buyer: { select: { name: true } } } },
        wallet: { select: { user: { select: { name: true } } } },
      },
    }),
    countPaymentIssues(),
  ]);

  return {
    // Amounts as strings: JSON cannot carry a BigInt.
    issues: rows.map((c) => ({
      id: c.id,
      issue: c.issue,
      paymentAccount: c.paymentAccount,
      providerPaymentId: c.providerPaymentId,
      amountPaise: String(c.amountPaise),
      issueAmountPaise: String(c.issueAmountPaise ?? c.amountPaise),
      currency: c.currency,
      transactionId: c.transactionId,
      forWhat: c.transaction
        ? `Deal · ${c.transaction.listing.cropName}`
        : c.retailPayment ? 'Shop orders' : c.wallet ? 'Wallet top-up' : 'Not known',
      payerName: c.transaction?.buyer.name ?? c.retailPayment?.buyer.name ?? c.wallet?.user.name ?? null,
      createdAt: c.createdAt,
    })),
    pagination: pagination(current, total),
  };
}

function cleanText(value: string | null | undefined, max: number): string | null {
  const text = (value ?? '').trim();
  if (text.length > max) throw new ApiError(400, `Keep it under ${max} characters`);
  return text || null;
}

/** Record how a payment that needed checking was dealt with. Once. */
export async function resolvePaymentIssue(captureId: string, adminId: string, rawNote: string) {
  const note = cleanText(rawNote, 500);
  if (!note) throw new ApiError(400, 'Say what was done, for example the refund reference');

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.paymentCapture.updateMany({
      where: { id: captureId, ...OPEN_ISSUE },
      data: { resolvedAt: new Date(), resolvedById: adminId, resolutionNote: note },
    });
    if (claimed.count === 0) {
      throw new ApiError(409, 'This payment has already been dealt with. Refresh the list.');
    }
    const capture = await tx.paymentCapture.findUniqueOrThrow({ where: { id: captureId } });
    await tx.auditLog.create({
      data: {
        actorId: adminId,
        actorRole: 'ADMIN',
        action: 'payment_capture.resolve',
        entityType: 'PaymentCapture',
        entityId: captureId,
        metadata: {
          issue: capture.issue,
          providerPaymentId: capture.providerPaymentId,
          issueAmountPaise: String(capture.issueAmountPaise ?? capture.amountPaise),
          note,
        },
      },
    });
    return { id: captureId, resolvedAt: capture.resolvedAt };
  });
}

/**
 * What a released deal owes its seller, in the deal's currency.
 * `freightMissing` when the seller owes a share of delivery nobody priced: the
 * amount is then before delivery, and a person has to settle it.
 */
export function sellerDue(tx: Parameters<typeof freightSummary>[0]) {
  const freight = freightSummary(tx);
  const freightMissing = freight.sellerReceives == null && tx.freightPaidBy !== 'BUYER';
  const amount = freight.sellerReceives
    ?? Math.round((tx.totalAmount - tx.platformFeeAmount) * 100) / 100;
  return { amount, freightMissing };
}

/** Released deals with no seller payment recorded, oldest first. */
export async function listSellersToPay(page = 1) {
  const { current, skip, take } = pageOf(page);
  const [rows, total] = await Promise.all([
    prisma.transaction.findMany({
      where: SELLER_UNPAID,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip,
      take,
      include: {
        listing: { select: { cropName: true } },
        shipment: { select: { transportCost: true } },
        farmer: {
          select: {
            id: true, name: true,
            // Whether there is anywhere to send it. Never the details: those
            // are read one seller at a time in Admin → Partners, and logged.
            farmerProfile: { select: { payoutUpiId: true, payoutAccountNumber: true, payoutIfsc: true, payoutAccountName: true } },
          },
        },
      },
    }),
    countSellersToPay(),
  ]);

  return {
    sellers: rows.map((t) => {
      const due = sellerDue(t);
      return {
        transactionId: t.id,
        cropName: t.listing.cropName,
        sellerName: t.farmer.name,
        hasPayoutDetails: t.farmer.farmerProfile ? hasPayoutDetails(t.farmer.farmerProfile) : false,
        isShopOrder: t.retailOrderId !== null,
        currency: t.currency,
        goods: t.totalAmount,
        platformFee: t.platformFeeAmount,
        due: due.amount,
        freightMissing: due.freightMissing,
        createdAt: t.createdAt,
      };
    }),
    pagination: pagination(current, total),
  };
}

/**
 * Record that a seller was paid for one released deal, or that nothing is owed
 * (an amount of 0). Once per deal.
 *
 * A note is required whenever the figure is not simply what the deal works out
 * to: a different amount, nothing paid, or a delivery share nobody priced.
 */
export async function recordSellerPayment(
  transactionId: string,
  adminId: string,
  input: { amount: number; reference?: string | null; note?: string | null },
) {
  if (!Number.isFinite(input.amount) || input.amount < 0) {
    throw new ApiError(400, 'Enter the amount paid, or 0 if nothing was owed');
  }
  const amountPaise = toPaise(input.amount);
  const reference = cleanText(input.reference, 100);
  const note = cleanText(input.note, 500);
  if (amountPaise > 0n && !reference) throw new ApiError(400, 'Enter the bank reference for this payment');

  return prisma.$transaction(async (tx) => {
    // Two admins recording the same deal: the second waits, then is refused.
    await tx.$queryRaw`SELECT 1 FROM "Transaction" WHERE "id" = ${transactionId} FOR UPDATE`;
    const deal = await tx.transaction.findUnique({
      where: { id: transactionId },
      include: { shipment: { select: { transportCost: true } }, sellerPayment: { select: { id: true } } },
    });
    if (!deal) throw new ApiError(404, 'Transaction not found');
    if (deal.paymentStatus !== 'RELEASED') {
      throw new ApiError(409, 'The buyer has not confirmed this delivery, so the seller is not due yet');
    }
    if (deal.sellerPayment) {
      throw new ApiError(409, 'A payment is already recorded for this deal. Refresh the list.');
    }

    const due = sellerDue(deal);
    if (amountPaise > toPaise(deal.totalAmount)) {
      throw new ApiError(400, 'That is more than the goods were sold for. Check the amount.');
    }
    if (!note && (amountPaise === 0n || due.freightMissing || amountPaise !== toPaise(due.amount))) {
      throw new ApiError(400, due.freightMissing
        ? 'Delivery was never priced on this deal. Add a note saying what was taken off for it.'
        : 'This is not the amount the deal works out to. Add a note saying why.');
    }

    const payment = await tx.sellerPayment.create({
      data: { transactionId, amountPaise, reference, note, recordedById: adminId },
    });
    await tx.auditLog.create({
      data: {
        actorId: adminId,
        actorRole: 'ADMIN',
        action: 'transaction.seller_payment.record',
        entityType: 'Transaction',
        entityId: transactionId,
        metadata: {
          amountPaise: String(amountPaise), due: due.amount, freightMissing: due.freightMissing,
          currency: deal.currency, reference, note,
        },
      },
    });
    return { id: payment.id, transactionId, amountPaise: String(amountPaise), createdAt: payment.createdAt };
  });
}
