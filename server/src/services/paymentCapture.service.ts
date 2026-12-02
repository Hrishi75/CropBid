// =============================================================================
// Payment captures: every payment that reached us, and what it was for
// =============================================================================
// Money that arrives is never allowed to leave no trace. Each capture is one
// row, written in the same database transaction as whatever it paid for, and a
// capture that paid for nothing (a second payment, one for a cancelled deal,
// one for the wrong amount, one we cannot place) is the same row with an
// `issue` on it. Those used to be acknowledged to the provider and dropped.
//
// An admin works the issues in Admin → Money. Resolving one records what was
// done; it moves no money, because refunds are still made by hand (CLAUDE.md
// §6).
// =============================================================================

import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import type { Prisma, PaymentIssue } from '../generated/prisma/client';
import { notifyAdminsPaymentIssue } from './notification.helpers';

// The merchant account every payment goes through today. Saved on each capture
// because a refund has to go back through the account that took the money.
// A different merchant account needs a different name, even at the same
// provider; never reuse one.
export const PAYMENT_ACCOUNT = 'razorpay';

/** A payment the provider says is captured, in whole paise. */
export interface CapturedPayment {
  id: string;
  orderId: string | null;
  amountPaise: bigint;
  currency: string;
}

/** Rupees, as the rest of the schema stores them, to whole paise. */
export function toPaise(amount: number): bigint {
  return BigInt(Math.round(amount * 100));
}

/**
 * Read a provider payment, refusing one with a part missing or malformed.
 * Recording a guess about money is worse than asking the provider to resend.
 */
export function readPayment(raw: unknown): CapturedPayment {
  const p = raw as { id?: unknown; order_id?: unknown; amount?: unknown; currency?: unknown } | null | undefined;
  const amount = typeof p?.amount === 'string' && /^\d+$/.test(p.amount) ? Number(p.amount) : p?.amount;
  if (
    typeof p?.id !== 'string' || p.id === ''
    || typeof p.currency !== 'string' || p.currency === ''
    || typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0
  ) {
    throw new ApiError(400, 'Payment details from the provider are incomplete');
  }
  return {
    id: p.id,
    orderId: typeof p.order_id === 'string' && p.order_id !== '' ? p.order_id : null,
    amountPaise: BigInt(amount),
    currency: p.currency.toUpperCase(),
  };
}

type Db = Prisma.TransactionClient;

export function findCapture(db: Db, providerPaymentId: string) {
  return db.paymentCapture.findUnique({
    where: { paymentAccount_providerPaymentId: { paymentAccount: PAYMENT_ACCOUNT, providerPaymentId } },
  });
}

/**
 * Write the capture. False when this payment is already recorded, which the
 * unique index decides, so it holds when two reports arrive together.
 *
 * `issueAmountPaise` defaults to the whole payment; a basket where only one
 * order was already paid passes that order's share.
 */
export async function saveCapture(
  db: Db,
  payment: CapturedPayment,
  link: { transactionId?: string; retailPaymentId?: string; walletId?: string },
  issue: PaymentIssue | null = null,
  issueAmountPaise: bigint = payment.amountPaise,
): Promise<boolean> {
  const { count } = await db.paymentCapture.createMany({
    data: [{
      id: randomUUID(),
      paymentAccount: PAYMENT_ACCOUNT,
      providerPaymentId: payment.id,
      providerOrderId: payment.orderId,
      amountPaise: payment.amountPaise,
      currency: payment.currency,
      ...link,
      issue,
      issueAmountPaise: issue ? issueAmountPaise : null,
    }],
    skipDuplicates: true,
  });
  return count === 1;
}

/** Money we cannot place. Kept, and the admins told, rather than dropped. */
export async function saveUnknownCapture(payment: CapturedPayment): Promise<void> {
  if (await saveCapture(prisma, payment, {}, 'UNKNOWN_ORDER')) {
    alertPaymentIssue(payment, 'UNKNOWN_ORDER');
  }
}

/** Best effort, after the commit: the row is the record, this is the nudge. */
export function alertPaymentIssue(payment: CapturedPayment, issue: PaymentIssue) {
  void notifyAdminsPaymentIssue(issue, Number(payment.amountPaise) / 100, payment.currency, payment.id)
    .catch(() => {});
}

/** What the payer is told when their money arrived but paid for nothing. */
export function paymentIssueError(issue: PaymentIssue): ApiError {
  const message = {
    DUPLICATE: 'This was already paid, so your second payment is not needed. CropBid has recorded it to send back to you.',
    ORDER_CLOSED: 'This order was already closed, so your payment is not needed. CropBid has recorded it to send back to you.',
    WRONG_AMOUNT: 'We received your payment, but not for the amount due. Please do not pay again. CropBid will check it and contact you.',
    UNKNOWN_ORDER: 'We received your payment but need to check what it was for. Please do not pay again. CropBid will contact you.',
  }[issue];
  return new ApiError(409, message, 'PAYMENT_NEEDS_REVIEW');
}
