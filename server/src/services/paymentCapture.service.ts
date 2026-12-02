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
import type { ProviderPayment } from '../payments';
import { notifyAdminsPaymentIssue } from './notification.helpers';

/**
 * A payment the provider says is captured, in whole paise. Carries the account
 * it came through, because a refund has to go back through the account that
 * took the money (src/payments/index.ts).
 */
export type CapturedPayment = ProviderPayment & { state: 'CAPTURED' };

export { toPaise } from '../payments/amounts';

/** Narrow a provider payment to a captured one, or say it is not. */
export function isCaptured(payment: ProviderPayment): payment is CapturedPayment {
  return payment.state === 'CAPTURED';
}

type Db = Prisma.TransactionClient;

export function findCapture(db: Db, paymentAccount: string, providerPaymentId: string) {
  return db.paymentCapture.findUnique({
    where: { paymentAccount_providerPaymentId: { paymentAccount, providerPaymentId } },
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
      paymentAccount: payment.account,
      providerPaymentId: payment.id,
      providerOrderId: payment.providerOrderId,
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
