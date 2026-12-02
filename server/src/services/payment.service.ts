// =============================================================================
// Payment Service — Razorpay (capture-only)
// =============================================================================
// FLOW (capture-only, dev-first):
//   1. Bid accepted        → Transaction created with paymentStatus AWAITING_PAYMENT
//   2. Buyer clicks "Pay"  → createOrder() creates a Razorpay Order, stores its id
//   3. Buyer pays in the Razorpay Checkout modal
//   4. Checkout returns    → verifyPayment() validates the HMAC signature, asks
//                            Razorpay whether the payment was CAPTURED and for
//                            how much, and only then flips the transaction to
//                            ESCROW. The signature alone says the payment is
//                            genuine, not that the money was taken.
//   5. (Backup) Razorpay   → handleWebhook() runs the same recording server-side, so
//      webhook                the payment is recorded even if the browser closes early
//
// EVERY CAPTURE IS RECORDED (paymentCapture.service), including one that pays
// for nothing: a second payment, one for a cancelled deal, one for the wrong
// amount, one nobody can place. Those wait for an admin instead of vanishing.
//
// Releasing funds to the farmer stays SIMULATED (status flip on delivery confirm,
// see transaction.service.ts). Real farmer payouts need Razorpay Route / RazorpayX
// and are intentionally out of scope here.
//
// Amounts: Razorpay works in the smallest currency sub-unit (paise for INR), so we
// multiply by 100 and round.
//
// RETAIL IS PAID BY THE BASKET. A household's lots from one shop form a
// RetailOrder with one delivery fee, and a RetailPayment covers one or more of
// those orders with one Razorpay order: the whole basket straight after
// checkout, or whatever is still owed from the Orders screen. Capturing it
// moves every lot of every order it covers into ESCROW. The smallest thing a
// shopper can pay for is a whole shop order, so there is no request that pays
// a shop's items piecemeal and skips its delivery fee.
// =============================================================================

import crypto, { randomUUID } from 'crypto';
import { signatureMatches } from '../utils/signature';
import Razorpay from 'razorpay';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { ApiError } from '../utils/ApiError';
import { notifyAdminsRetailOverpaid, notifySellersMissingPayoutDetails } from './notification.helpers';
import { buyerPayable, buyerPaysFreight } from '../utils/freight';
import type { PaymentIssue, Transaction } from '../generated/prisma/client';
import {
  alertPaymentIssue, findCapture, paymentIssueError, readPayment, saveCapture, saveUnknownCapture, toPaise,
  type CapturedPayment,
} from './paymentCapture.service';
import { recordTopup } from './wallet.service';

// Single shared client. Null when keys are not configured so the rest of the app
// still boots (payments simply return 503).
const razorpay = config.razorpay.keyId && config.razorpay.keySecret
  ? new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret })
  : null;

function requireRazorpay(): Razorpay {
  if (!razorpay) {
    throw new ApiError(503, 'Payments are not configured (missing RAZORPAY_KEY_ID/SECRET)');
  }
  return razorpay;
}

// =============================================================================
// CREATE ORDER — Buyer initiates payment for a transaction
// =============================================================================
export async function createOrder(transactionId: string, userId: string) {
  const client = requireRazorpay();

  const transaction = await prisma.transaction.findUnique({
    where: { id: transactionId },
  });

  if (!transaction) throw new ApiError(404, 'Transaction not found');
  if (transaction.buyerId !== userId) {
    throw new ApiError(403, 'Only the buyer can pay for this transaction');
  }
  if (transaction.retailOrderId) {
    return createRetailPayment([transaction.retailOrderId], userId, transaction.id);
  }
  if (transaction.paymentStatus !== 'AWAITING_PAYMENT') {
    throw new ApiError(400, `Transaction is not awaiting payment (status: ${transaction.paymentStatus})`);
  }

  // The buyer pays the goods and their share of delivery together, so a deal
  // where they owe a share cannot be paid before ops have quoted it.
  if (buyerPaysFreight(transaction.freightPaidBy) && transaction.freightQuote == null) {
    throw new ApiError(409, 'CropBid is pricing the delivery for this deal. You can pay once the quote is in; we will notify you.', 'FREIGHT_QUOTE_PENDING');
  }
  const amountInSubunits = Math.round(buyerPayable(transaction) * 100);

  // Idempotency: if an order was already created (e.g. buyer dismissed the modal
  // and clicked Pay again), reuse it. Minting a fresh order would orphan the first
  // one — a webhook for it could no longer be matched back to this transaction.
  if (transaction.razorpayOrderId) {
    return {
      orderId: transaction.razorpayOrderId,
      amount: amountInSubunits,
      currency: transaction.currency,
      keyId: config.razorpay.keyId,
      transactionId: transaction.id,
    };
  }

  const order = await client.orders.create({
    amount: amountInSubunits,
    currency: transaction.currency, // INR works in Razorpay test mode out of the box
    // A new receipt each time. Razorpay refuses a receipt it has seen, and this
    // used to be the deal's id: if Razorpay made the order but we failed to
    // store it, every retry was refused and the buyer could never pay. An order
    // we did not store is unpayable, since nobody was given its id, and the
    // notes still say which deal it was for. Hyphens out: the limit is 40.
    receipt: randomUUID().replace(/-/g, ''),
    notes: { transactionId: transaction.id, buyerId: transaction.buyerId },
  });

  // Conditional on the quote this order was priced with: ops correcting the
  // quote while the order was being created must not leave the buyer paying
  // the old figure. A miss leaves an unpaid Razorpay order behind, which is
  // harmless, and the buyer is asked to try again at the new amount.
  const stored = await prisma.transaction.updateMany({
    where: {
      id: transaction.id,
      razorpayOrderId: null,
      paymentStatus: 'AWAITING_PAYMENT',
      freightQuote: transaction.freightQuote,
    },
    data: { razorpayOrderId: order.id },
  });
  if (stored.count === 0) {
    // A second Pay pressed at the same moment got its order stored first: hand
    // that one back, as the reuse branch above would have.
    const now = await prisma.transaction.findUnique({ where: { id: transaction.id } });
    if (now?.razorpayOrderId && now.paymentStatus === 'AWAITING_PAYMENT' && now.freightQuote === transaction.freightQuote) {
      return {
        orderId: now.razorpayOrderId,
        amount: amountInSubunits,
        currency: now.currency,
        keyId: config.razorpay.keyId,
        transactionId: now.id,
      };
    }
    throw new ApiError(409, 'The amount for this deal just changed. Open the payment again to see the new total.', 'PAYMENT_AMOUNT_CHANGED');
  }

  // keyId is returned so the client can open Checkout without hardcoding it.
  return {
    orderId: order.id,
    amount: amountInSubunits,
    currency: transaction.currency,
    keyId: config.razorpay.keyId,
    transactionId: transaction.id,
  };
}

// =============================================================================
// CREATE RETAIL PAYMENT: one Razorpay order for one or more shop orders
// =============================================================================
// `viaTransactionId` is echoed back when the request came in through one of a
// shop order's lots, so a client that asked about a lot can find its way back.

// A basket spans a handful of shops. The cap keeps one payment from covering an
// unbounded list of orders.
const MAX_ORDERS_PER_PAYMENT = 20;

export async function createRetailPayment(
  retailOrderIds: string[],
  userId: string,
  viaTransactionId?: string,
) {
  const client = requireRazorpay();

  const ids = [...new Set(retailOrderIds)];
  if (ids.length === 0) throw new ApiError(400, 'Nothing to pay for');
  if (ids.length > MAX_ORDERS_PER_PAYMENT) {
    throw new ApiError(400, `One payment can cover at most ${MAX_ORDERS_PER_PAYMENT} orders`);
  }

  const orders = await prisma.retailOrder.findMany({
    where: { id: { in: ids } },
    include: { transactions: { select: { paymentStatus: true } } },
  });

  if (orders.length !== ids.length) throw new ApiError(404, 'Order not found');
  if (orders.some((o) => o.buyerId !== userId)) {
    throw new ApiError(403, 'Only the buyer can pay for these orders');
  }
  if (orders.some((o) => o.cancelledAt)) {
    throw new ApiError(400, 'One of these orders has been cancelled. Refresh your orders and try again.');
  }
  if (orders.some((o) => o.paidAt || !o.transactions.every((t) => t.paymentStatus === 'AWAITING_PAYMENT'))) {
    throw new ApiError(400, 'One of these orders is not awaiting payment. Refresh your orders and try again.');
  }
  const currency = orders[0].currency;
  if (orders.some((o) => o.currency !== currency)) {
    throw new ApiError(400, 'Orders in different currencies cannot be paid together');
  }

  // Money is a Float across the schema; round the sum to paise once.
  const amount = Math.round(orders.reduce((sum, o) => sum + o.totalAmount, 0) * 100) / 100;
  const amountInSubunits = Math.round(amount * 100);
  const answer = (paymentId: string, razorpayOrderId: string) => ({
    orderId: razorpayOrderId,
    amount: amountInSubunits,
    currency,
    keyId: config.razorpay.keyId,
    retailPaymentId: paymentId,
    retailOrderIds: ids,
    ...(viaTransactionId ? { transactionId: viaTransactionId } : {}),
  });

  // LOOK-THEN-CREATE, UNDER A LOCK ON THIS SHOPPER'S PAYMENTS.
  //
  // The same set again (the shopper dismissed the modal and pressed Pay again)
  // has to get the same Razorpay order back: a fresh one would leave two open
  // orders for the same money, and the shopper one tap from paying twice.
  // Looking and then creating is not atomic on its own, and review caught it:
  // two Pay presses landing together both find nothing and both open a payable
  // window. So the whole thing runs inside a transaction that first takes an
  // advisory lock on this buyer's payments, the same pattern the address book
  // uses for "exactly one default".
  //
  // The Razorpay call sits inside that lock, holding it for a network round
  // trip. It is per shopper, so the only requests that ever wait on it are that
  // shopper's own, which is exactly the case being serialised.
  //
  // WHY THE EXTERNAL CALL IS IN HERE, AND WHY THE TIMEOUT IS GENEROUS.
  // Review asked for it outside, which would mean committing the row first and
  // calling Razorpay after. That releases the lock before the call and puts
  // back the bug the lock exists for: two presses, two payable orders. Keeping
  // it inside costs a transaction held open for one HTTP round trip, so the
  // timeout is raised well past Razorpay's own: on the default 5s a slow reply
  // would roll the row back while Razorpay kept a live order.
  //
  // If it does abort, the caller gets an error and never learns the order id,
  // so what is left behind is an order nobody can pay rather than money nobody
  // can match. Razorpay expires those on its own.
  return prisma.$transaction(async (tx) => {
    // $executeRaw, not $queryRaw: the function returns void and Prisma cannot
    // deserialise a void column, so $queryRaw throws on every call.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`retailpay:${userId}`}))`;

    const open = await tx.retailPayment.findMany({
      where: {
        buyerId: userId,
        paidAt: null,
        razorpayOrderId: { not: null },
        orders: { some: { id: { in: ids } } },
      },
      include: { orders: { select: { id: true } } },
    });
    const same = open.find((p) =>
      p.orders.length === ids.length
      && p.orders.every((o) => ids.includes(o.id))
      && p.amount === amount);
    if (same) return answer(same.id, same.razorpayOrderId!);

    // Razorpay first, then the row, so a failed call leaves nothing behind: a
    // payment row always has the order it names.
    const paymentId = randomUUID();
    const rzp = await client.orders.create({
      amount: amountInSubunits,
      currency,
      receipt: paymentId,
      notes: { retailPaymentId: paymentId, buyerId: userId },
    });

    await tx.retailPayment.create({
      data: {
        id: paymentId,
        buyerId: userId,
        amount,
        currency,
        razorpayOrderId: rzp.id,
        orders: { connect: ids.map((id) => ({ id })) },
      },
    });

    return answer(paymentId, rzp.id);
  }, {
    // Razorpay's client gives up long before this; the room is for a slow
    // reply, not for a hung one.
    timeout: 20_000,
    maxWait: 10_000,
  });
}

// Razorpay signs the handshake as HMAC_SHA256(order_id + "|" + payment_id, secret).
function checkoutSignatureValid(orderId: string, paymentId: string, signature: string): boolean {
  const expected = crypto
    .createHmac('sha256', config.razorpay.keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  // Constant-time, and safe on a signature of the wrong byte length.
  return signatureMatches(expected, signature);
}

// =============================================================================
// VERIFY PAYMENT — Validate the Checkout callback signature
// =============================================================================
// Razorpay signs the handshake as HMAC_SHA256(order_id + "|" + payment_id, secret).
// A match proves the payment is genuine, NOT that it was captured: with
// auto-capture off, an authorised payment signs just the same and its money can
// still go back. So Razorpay is asked before anything is marked paid.

// A payment not final yet, or one we could not ask about. Never "try again":
// the money may be on its way, and the webhook records it when it arrives.
const PAYMENT_PENDING = 'We are still confirming your payment. Please do not pay again. Check back in a few minutes.';

async function fetchCaptured(client: Razorpay, orderId: string, paymentId: string): Promise<CapturedPayment> {
  const payment = await client.payments.fetch(paymentId).catch((err: { statusCode?: number } | undefined) => {
    console.error(`Could not check payment ${paymentId} with Razorpay:`, err?.statusCode ?? 'no response');
    throw new ApiError(503, PAYMENT_PENDING, 'PAYMENT_PENDING');
  });

  if (payment.order_id !== orderId) {
    throw new ApiError(400, 'This payment belongs to a different order');
  }
  if (payment.status === 'created' || payment.status === 'authorized') {
    throw new ApiError(409, PAYMENT_PENDING, 'PAYMENT_PENDING');
  }
  if (payment.status === 'refunded') {
    throw new ApiError(409, 'This payment was refunded, so your order is not paid.', 'PAYMENT_NOT_CAPTURED');
  }
  if (payment.status !== 'captured') {
    throw new ApiError(409, 'This payment did not go through. If money left your account, wait before paying again: your bank may still confirm it.', 'PAYMENT_NOT_CAPTURED');
  }
  return readPayment(payment);
}

export async function verifyPayment(
  userId: string,
  orderId: string,
  paymentId: string,
  signature: string
) {
  const client = requireRazorpay();

  const transaction = await prisma.transaction.findUnique({
    where: { razorpayOrderId: orderId },
  });

  if (transaction) {
    if (transaction.buyerId !== userId) {
      throw new ApiError(403, 'Only the buyer can confirm this payment');
    }
    if (!checkoutSignatureValid(orderId, paymentId, signature)) {
      throw new ApiError(400, 'Payment signature verification failed');
    }
    // The webhook got here first: answer from what it recorded, without asking
    // Razorpay again, and the same way this page would have.
    const earlier = await findCapture(prisma, paymentId);
    if (earlier?.transactionId === transaction.id) {
      if (earlier.issue) throw paymentIssueError(earlier.issue);
      return { kind: 'transaction' as const, transaction };
    }
    if (transaction.razorpayPaymentId === paymentId && transaction.paymentStatus !== 'AWAITING_PAYMENT') {
      // Paid before captures were recorded.
      return { kind: 'transaction' as const, transaction };
    }
    const recorded = await recordTradeCapture(transaction.id, await fetchCaptured(client, orderId, paymentId));
    if (recorded.issue) throw paymentIssueError(recorded.issue);
    return { kind: 'transaction' as const, transaction: recorded.transaction };
  }

  const retailPayment = await prisma.retailPayment.findUnique({
    where: { razorpayOrderId: orderId },
  });
  if (!retailPayment) throw new ApiError(404, 'No order found for this payment');
  if (retailPayment.buyerId !== userId) {
    throw new ApiError(403, 'Only the buyer can confirm this payment');
  }
  if (!checkoutSignatureValid(orderId, paymentId, signature)) {
    throw new ApiError(400, 'Payment signature verification failed');
  }
  // The webhook got here first. Its record decides the answer, not the
  // payment row: a payment for orders that were all cancelled still stamps
  // the row as paid, and answering from that told the shopper it bought
  // something (review caught it).
  const earlier = await findCapture(prisma, paymentId);
  if (earlier?.retailPaymentId === retailPayment.id) {
    if (earlier.issue && earlier.issueAmountPaise === earlier.amountPaise) throw paymentIssueError(earlier.issue);
    return { kind: 'retailPayment' as const, retailPayment: await readCapturedRetailPayment(retailPayment.id) };
  }
  if (retailPayment.paidAt && retailPayment.razorpayPaymentId === paymentId) {
    // Paid before captures were recorded.
    return { kind: 'retailPayment' as const, retailPayment: await readCapturedRetailPayment(retailPayment.id) };
  }
  const recorded = await recordRetailCapture(retailPayment.id, await fetchCaptured(client, orderId, paymentId));
  // Only when the money paid for nothing. A basket where one order was already
  // paid still paid for the rest, so the shopper sees their orders.
  if (recorded.issue && recorded.paidNothing) throw paymentIssueError(recorded.issue);
  return { kind: 'retailPayment' as const, retailPayment: await readCapturedRetailPayment(retailPayment.id) };
}

// =============================================================================
// WEBHOOK — Server-to-server confirmation (source of truth)
// =============================================================================
// Razorpay signs the RAW request body with the webhook secret. We must verify
// against the exact bytes received (see app.ts: express.raw on this route).
export async function handleWebhook(rawBody: Buffer, signature: string | undefined) {
  if (!config.razorpay.webhookSecret) {
    throw new ApiError(503, 'Webhook secret not configured');
  }
  if (!signature) throw new ApiError(400, 'Missing webhook signature');

  const expected = crypto
    .createHmac('sha256', config.razorpay.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const valid = signatureMatches(expected, signature);

  if (!valid) throw new ApiError(400, 'Invalid webhook signature');

  const event = JSON.parse(rawBody.toString('utf8'));

  // Successful captures only. The body is signed, so the amount and currency on
  // it are Razorpay's own.
  if (event?.event === 'payment.captured' || event?.event === 'order.paid') {
    await recordWebhookCapture(readPayment(event?.payload?.payment?.entity));
  }

  return { received: true };
}

// Place a captured payment: a trade deal, a basket, a wallet top-up, or none of
// them. If we cannot find out which, throwing makes Razorpay send it again,
// where answering "received" would lose it.
async function recordWebhookCapture(payment: CapturedPayment): Promise<void> {
  if (await findCapture(prisma, payment.id)) return;
  if (!payment.orderId) return saveUnknownCapture(payment);

  const transaction = await prisma.transaction.findUnique({
    where: { razorpayOrderId: payment.orderId },
    select: { id: true },
  });
  if (transaction) {
    await recordTradeCapture(transaction.id, payment);
    return;
  }

  const retailPayment = await prisma.retailPayment.findUnique({
    where: { razorpayOrderId: payment.orderId },
    select: { id: true },
  });
  if (retailPayment) {
    await recordRetailCapture(retailPayment.id, payment);
    return;
  }

  // A top-up has no row of its own until it is credited: its order's notes say
  // whose wallet it is for. Without this, a top-up whose browser closed early
  // was paid for and never credited.
  const order = await findRazorpayOrder(payment.orderId);
  if (order?.notes?.kind === 'wallet_topup' && order.notes.walletId != null) {
    await recordTopup(payment, String(order.notes.walletId));
    return;
  }
  await saveUnknownCapture(payment);
}

/** Null only when Razorpay says there is no such order. Anything else throws. */
async function findRazorpayOrder(orderId: string) {
  const client = requireRazorpay();
  try {
    return await client.orders.fetch(orderId);
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode;
    if (status === 400 || status === 404) return null;
    throw new ApiError(503, 'Could not check what this payment was for');
  }
}

// =============================================================================
// recordTradeCapture: record the money, and pay the deal if it is owed
// =============================================================================
// One database transaction, under a lock on the deal. The browser callback and
// the webhook both land here: the second finds the capture already recorded
// and changes nothing. A refund or a release waits for the lock, or is seen.
async function recordTradeCapture(
  transactionId: string,
  payment: CapturedPayment,
): Promise<{ transaction: Transaction; issue: PaymentIssue | null }> {
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Transaction" WHERE "id" = ${transactionId} FOR UPDATE`;
    const deal = await tx.transaction.findUnique({ where: { id: transactionId } });
    if (!deal) throw new ApiError(404, 'Transaction not found');

    const recorded = await findCapture(tx, payment.id);
    if (recorded) return { transaction: deal, issue: recorded.issue, isNew: false };

    const issue = tradeCaptureIssue(deal, payment);
    if (!(await saveCapture(tx, payment, { transactionId }, issue))) {
      // Recorded elsewhere since the read above, which only a payment report
      // for another item could do. Roll back rather than pay a deal with it.
      throw new ApiError(409, 'This payment is already recorded', 'PAYMENT_NEEDS_REVIEW');
    }
    if (issue || deal.paymentStatus !== 'AWAITING_PAYMENT') {
      return { transaction: deal, issue, isNew: true };
    }
    const transaction = await tx.transaction.update({
      where: { id: transactionId },
      data: { paymentStatus: 'ESCROW', razorpayPaymentId: payment.id },
    });
    return { transaction, issue, isNew: true };
  });

  if (outcome.isNew && outcome.issue) alertPaymentIssue(payment, outcome.issue);
  if (outcome.isNew && !outcome.issue) {
    // The money is now ours to pass on, and nobody has checked there is
    // anywhere to pass it to. Fired here rather than at settlement because the
    // seller should be asked while the order is being packed, not when the
    // buyer is waiting on a transfer. Best-effort: a notification must never
    // undo a capture that has already happened at the bank.
    void notifySellersMissingPayoutDetails([outcome.transaction.farmerId]).catch(() => {});
  }
  return { transaction: outcome.transaction, issue: outcome.issue };
}

// Why this payment does not pay this deal, or null when it does. A deal paid by
// this very payment before captures were recorded is not an issue.
function tradeCaptureIssue(deal: Transaction, payment: CapturedPayment): PaymentIssue | null {
  if (deal.razorpayPaymentId === payment.id) return null;
  if (deal.paymentStatus === 'CANCELLED' || deal.paymentStatus === 'REFUNDED') return 'ORDER_CLOSED';
  if (deal.paymentStatus !== 'AWAITING_PAYMENT') return 'DUPLICATE';
  if (payment.currency !== deal.currency || payment.amountPaise !== toPaise(buyerPayable(deal))) return 'WRONG_AMOUNT';
  return null;
}

// =============================================================================
// recordRetailCapture: the same, for every order a basket payment covers
// =============================================================================
// One database transaction, so a payment is never recorded with only some of
// its orders paid. It locks the payment row, and the second report of the same
// payment finds it recorded and does nothing.
//
// An order can sit in more than one payment. Whichever captures first pays
// for it; if a later one captures too, its share for that order is money taken
// twice. The same goes for an order cancelled while one of its payments was
// still open and then paid anyway. Either way it is recorded and the admins are
// told, because that refund is manual.
//
// THE REFUND IS RECORDED INSIDE THE SAME TRANSACTION as the capture, which
// review caught: written afterwards, a failed audit insert lost the only
// durable trace while the capture itself stood, and every later callback
// skipped the branch. The audit row and the capture's issue now commit with the
// payment or none of them does. The notification stays best-effort on top.
async function recordRetailCapture(
  retailPaymentId: string,
  captured: CapturedPayment,
): Promise<{ issue: PaymentIssue | null; paidNothing: boolean }> {
  const now = new Date();
  const razorpayPaymentId = captured.id;

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "RetailPayment" WHERE "id" = ${retailPaymentId} FOR UPDATE`;
    const payment = await tx.retailPayment.findUniqueOrThrow({
      where: { id: retailPaymentId },
      include: {
        // In id order, so two payments sharing orders take their rows in the
        // same order and cannot wait on each other.
        orders: { select: { id: true, totalAmount: true, cancelledAt: true }, orderBy: { id: 'asc' } },
        buyer: { select: { name: true } },
      },
    });

    const recorded = await findCapture(tx, captured.id);
    if (recorded) {
      return { payment, refundDue: 0, isNew: false, issue: recorded.issue, paidNothing: recorded.issueAmountPaise === recorded.amountPaise };
    }

    // Money that pays for none of the orders: this payment was already paid by
    // another one, or it is not the amount we asked for.
    const whole: PaymentIssue | null = payment.paidAt
      ? (payment.razorpayPaymentId === captured.id ? null : 'DUPLICATE')
      : (captured.currency !== payment.currency || captured.amountPaise !== toPaise(payment.amount)
        ? 'WRONG_AMOUNT'
        : null);
    if (whole || payment.paidAt) {
      const isNew = await saveCapture(tx, captured, { retailPaymentId }, whole);
      if (!isNew) throw new ApiError(409, 'This payment is already recorded', 'PAYMENT_NEEDS_REVIEW');
      return { payment, refundDue: 0, isNew, issue: whole, paidNothing: whole !== null };
    }

    await tx.retailPayment.update({
      where: { id: retailPaymentId },
      data: { paidAt: now, razorpayPaymentId },
    });

    // Orders this payment did not buy: already paid by another payment, or
    // cancelled before it landed. Their share was still taken.
    const overpaid: { id: string; totalAmount: number; cancelledAt: Date | null }[] = [];
    for (const order of payment.orders) {
      const paid = await tx.retailOrder.updateMany({
        where: { id: order.id, paidAt: null, cancelledAt: null },
        data: { paidAt: now },
      });
      if (paid.count === 0) {
        overpaid.push(order);
        continue;
      }
      await tx.transaction.updateMany({
        where: { retailOrderId: order.id, paymentStatus: 'AWAITING_PAYMENT' },
        data: { paymentStatus: 'ESCROW', razorpayPaymentId },
      });
    }
    const refundDue = Math.round(overpaid.reduce((sum, o) => sum + o.totalAmount, 0) * 100) / 100;
    const issue: PaymentIssue | null = overpaid.length === 0
      ? null
      : overpaid.every((o) => o.cancelledAt) ? 'ORDER_CLOSED' : 'DUPLICATE';
    if (!(await saveCapture(tx, captured, { retailPaymentId }, issue, toPaise(refundDue)))) {
      throw new ApiError(409, 'This payment is already recorded', 'PAYMENT_NEEDS_REVIEW');
    }
    if (overpaid.length > 0) {
      // Not recordAudit(): that writes through the top-level client and
      // swallows its own errors, so it could land after this transaction, or
      // not at all. Written here it stands or falls with the capture.
      await tx.auditLog.create({
        data: {
          actorId: null,
          actorRole: 'SYSTEM',
          action: 'retail_payment.overpaid',
          entityType: 'RetailPayment',
          entityId: payment.id,
          metadata: {
            razorpayPaymentId,
            refundDue,
            currency: payment.currency,
            retailOrderIds: overpaid.map((o) => o.id),
          },
        },
      });
    }
    return { payment, refundDue, isNew: true, issue, paidNothing: overpaid.length === payment.orders.length };
  });

  if (outcome.isNew && outcome.issue) {
    if (outcome.refundDue > 0) {
      void notifyAdminsRetailOverpaid(
        outcome.payment.buyer.name, outcome.refundDue, outcome.payment.currency, razorpayPaymentId, outcome.payment.id,
      ).catch(() => {});
    } else {
      alertPaymentIssue(captured, outcome.issue);
    }
  }

  if (outcome.isNew && !outcome.paidNothing) {
    // Same as the trade path: every shop that now has money waiting is asked
    // for somewhere to send it, once. Read off the rows just written, because
    // a payment covering two shops has to reach both of them.
    const paid = await readCapturedRetailPayment(retailPaymentId);
    void notifySellersMissingPayoutDetails(
      paid.orders.flatMap((o) => o.transactions.filter((t) => t.paymentStatus === 'ESCROW').map((t) => t.farmerId)),
    ).catch(() => {});
  }

  return { issue: outcome.issue, paidNothing: outcome.paidNothing };
}

function readCapturedRetailPayment(retailPaymentId: string) {
  return prisma.retailPayment.findUniqueOrThrow({
    where: { id: retailPaymentId },
    include: {
      orders: {
        select: {
          id: true,
          totalAmount: true,
          transactions: { select: { id: true, paymentStatus: true, farmerId: true } },
        },
      },
    },
  });
}
