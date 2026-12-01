// =============================================================================
// Wallet — prepaid credits
// =============================================================================
// A shopper tops the wallet up with money and holds credits. 1 CREDIT IS 1
// RUPEE: no exchange rate, no bonus multiplier, no expiry. Every one of those
// is a pricing decision nobody has taken, and putting one here would show a
// number on screen that no one can justify.
//
// THE LEDGER IS THE RECORD, THE BALANCE IS A CACHE. `WalletEntry` rows are the
// truth; `Wallet.balance` is the running total kept beside them so the navbar
// does not sum history on every paint. Both move inside one interactive
// transaction, so they cannot drift.
//
// A TOP-UP IS CREDITED FROM TWO PLACES, the browser result and the webhook,
// and both go through recordTopup(), which writes the payment's capture and
// the credit together. Before the webhook did it, closing the page early left a
// top-up paid for and never credited.
//
// WHAT MAKES A DOUBLE CREDIT IMPOSSIBLE: `WalletEntry.razorpayPaymentId` is
// UNIQUE, and so is the payment on its capture. The verify endpoint can be called twice by a retrying client, or by a
// webhook racing the checkout callback, and the second insert loses to the
// constraint rather than crediting the account again. That is a database
// guarantee, not a check-then-act, so it holds under genuine concurrency where
// a "have we seen this payment?" lookup would not.
//
// THIS IS REAL MONEY IN, and unlike settlement (CLAUDE.md §6) the credit side
// is genuinely complete: the rupees reach the platform account and the credits
// exist. What credits CANNOT do yet is pay for an order. `spend()` is written
// and tested, but nothing calls it: wiring it into checkout changes escrow and
// refunds and is its own piece of work. Until then a shopper can load a wallet
// and not spend it, which is why the app says so on the wallet screen.
// =============================================================================

import crypto from 'crypto';
import { signatureMatches } from '../utils/signature';
import Razorpay from 'razorpay';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { ApiError } from '../utils/ApiError';
import { isDeletedAccount } from '../utils/deletedAccount';
import type { PaymentIssue, Prisma, WalletEntryType } from '../generated/prisma/client';
import {
  alertPaymentIssue, findCapture, paymentIssueError, readPayment, saveCapture, type CapturedPayment,
} from './paymentCapture.service';

// Single shared client, mirroring payment.service. Null when keys are absent so
// the app still boots and everything else keeps working.
const razorpay = config.razorpay.keyId && config.razorpay.keySecret
  ? new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret })
  : null;

function requireRazorpay(): Razorpay {
  if (!razorpay) {
    throw new ApiError(503, 'Payments are not configured (missing RAZORPAY_KEY_ID/SECRET)');
  }
  return razorpay;
}

/**
 * The smallest and largest single top-up.
 *
 * A floor because a ₹1 top-up costs more in payment-gateway fees than it adds.
 * A ceiling because an unbounded prepaid balance is a money-laundering surface
 * and a support problem, and because a mistyped amount should bounce rather
 * than charge somebody ₹500,000. Neither number is sacred; both are one edit.
 */
export const MIN_TOPUP = 100;
export const MAX_TOPUP = 50_000;

type WalletRow = Prisma.WalletGetPayload<object>;
type WalletEntryRow = Prisma.WalletEntryGetPayload<object>;

/**
 * Credits are rounded to 2dp on every write.
 *
 * `Float` is the wrong type for money and it is what the rest of the schema
 * uses (Transaction.totalAmount, Bid.totalAmount), so this does not make it
 * worse. What it does is stop 0.1 + 0.2 from persisting as
 * 0.30000000000000004 and then compounding entry after entry.
 */
function credits(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * The caller's wallet, created on first read.
 *
 * Created lazily rather than at signup because most accounts never top one up,
 * and a row per user that is permanently zero exists only to be joined against.
 * `upsert` rather than find-then-create so two simultaneous first reads cannot
 * both try to insert.
 */
export async function getWallet(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { currency: true },
  });
  if (!user) throw new ApiError(404, 'Account not found');

  return prisma.wallet.upsert({
    where: { userId },
    // The wallet follows the ACCOUNT's currency. A wallet holding INR for a USD
    // account would be a bug that only shows up at the till.
    create: { userId, currency: user.currency },
    update: {},
  });
}

/**
 * Move credits, and write the ledger row that explains the movement.
 *
 * The only function that writes `Wallet.balance`. Everything else goes through
 * here, so there is exactly one place where the balance and the ledger can
 * disagree, and it is a place with a transaction around it.
 *
 * `delta` is signed: positive adds, negative removes.
 */
async function applyEntry(
  tx: Prisma.TransactionClient,
  input: {
    walletId: string;
    type: WalletEntryType;
    delta: number;
    note?: string | null;
    razorpayPaymentId?: string | null;
    razorpayOrderId?: string | null;
  },
) {
  const delta = credits(input.delta);

  // LOCK THE ROW FIRST. Re-reading inside the transaction is not enough:
  // Postgres defaults to READ COMMITTED, so two concurrent top-ups both read
  // the same balance, both compute from it, and the second `set` overwrites the
  // first. Both ledger entries commit and the cached balance reflects only one
  // of them, so paid-for credits vanish.
  //
  // The unique index on razorpayPaymentId does NOT cover this: it deduplicates
  // one payment, and this is two different payments arriving together.
  //
  // FOR UPDATE makes the second transaction wait for the first to commit and
  // then read the balance it actually left behind. A wallet is written a
  // handful of times in its life, so the contention this serialises is
  // vanishingly rare and the cost of holding the lock is nothing.
  await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${input.walletId} FOR UPDATE`;

  const wallet = await tx.wallet.findUniqueOrThrow({
    where: { id: input.walletId },
    select: { balance: true },
  });

  const balanceAfter = credits(wallet.balance + delta);

  // Refuse rather than allow a negative balance. Credits are prepaid: there is
  // no overdraft, and a wallet that can go below zero is a debt the product has
  // no way to collect.
  if (balanceAfter < 0) {
    throw new ApiError(400, 'Not enough credits');
  }

  const entry = await tx.walletEntry.create({
    data: {
      walletId: input.walletId,
      type: input.type,
      amount: delta,
      balanceAfter,
      note: input.note ?? null,
      razorpayPaymentId: input.razorpayPaymentId ?? null,
      razorpayOrderId: input.razorpayOrderId ?? null,
    },
  });

  // `set` rather than `increment`, because balanceAfter is the number already
  // written onto the ledger row and the two must be the same figure. An
  // increment could round differently and leave the statement disagreeing with
  // the balance by a paisa.
  const updated = await tx.wallet.update({
    where: { id: input.walletId },
    data: { balance: balanceAfter },
  });

  return { wallet: updated, entry };
}

/**
 * Start a top-up: a Razorpay order for `amount` rupees.
 *
 * No credits are created here. They are created on verify, once the money is
 * real. An order is only an intent, and a shopper who opens checkout and walks
 * away must not end up with a balance.
 */
export async function createTopupOrder(userId: string, amount: number) {
  const client = requireRazorpay();

  if (!Number.isFinite(amount)) throw new ApiError(400, 'Enter an amount');
  const value = credits(amount);
  if (value < MIN_TOPUP) throw new ApiError(400, `The smallest top-up is ₹${MIN_TOPUP}`);
  if (value > MAX_TOPUP) throw new ApiError(400, `The largest top-up is ₹${MAX_TOPUP.toLocaleString('en-IN')}`);

  const wallet = await getWallet(userId);

  const order = await client.orders.create({
    // Razorpay works in the smallest unit, so rupees become paise. Rounded
    // rather than truncated: 0.1 + 0.2 in paise would otherwise short the
    // charge by one.
    amount: Math.round(value * 100),
    currency: wallet.currency,
    receipt: `wallet_${wallet.id.slice(0, 8)}_${Date.now()}`,
    notes: { kind: 'wallet_topup', userId, walletId: wallet.id },
  });

  return {
    orderId: order.id,
    amount: value,
    currency: wallet.currency,
    keyId: config.razorpay.keyId,
  };
}

/**
 * Finish a top-up: check Razorpay's signature, then credit the wallet.
 *
 * Razorpay signs the handshake as HMAC_SHA256(order_id + "|" + payment_id).
 * A caller who cannot produce that signature has not paid, so the check comes
 * before anything is written.
 */
export async function verifyTopup(
  userId: string,
  orderId: string,
  paymentId: string,
  signature: string,
) {
  const client = requireRazorpay();

  const expected = crypto
    .createHmac('sha256', config.razorpay.keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  // Constant-time, and safe on a signature of the wrong byte length.
  const valid = signatureMatches(expected, signature);

  if (!valid) throw new ApiError(400, 'Payment signature verification failed');

  // THE AMOUNT COMES FROM RAZORPAY, NEVER FROM THE CLIENT. A request that got
  // to say how much it had paid would be a request that could mint credits for
  // free, and the signature above proves only that the payment is genuine, not
  // what it was worth.
  const payment = await client.payments.fetch(paymentId);

  if (payment.order_id !== orderId) {
    throw new ApiError(400, 'This payment belongs to a different order');
  }

  // CAPTURED ONLY. `authorized` means the funds are reserved, not taken: the
  // capture can still fail or simply never happen, and crediting on it hands
  // out spendable balance for money that never arrived.
  if (payment.status !== 'captured') {
    throw new ApiError(400, `Payment is ${payment.status}, not captured`);
  }

  const wallet = await getWallet(userId);

  // OWNERSHIP IS PROVED FROM THE ORDER, NOT THE PAYMENT.
  //
  // `createTopupOrder` stamps the wallet id onto the ORDER's notes. Razorpay
  // does not copy those onto the payment entity, so reading `payment.notes`
  // found nothing and the check passed by default. That let a signed payment
  // from any other flow on this account be replayed here and credited as
  // wallet funds, on top of paying for whatever it was actually for.
  //
  // Fetching the order is one extra call on a path that already makes two, and
  // it is the only place the binding actually lives.
  const order = await client.orders.fetch(orderId);
  const orderWalletId = order.notes?.walletId;

  if (orderWalletId !== wallet.id) {
    throw new ApiError(403, 'This payment was not for your wallet');
  }
  // An order with no wallet stamp is not a top-up order at all. Refused rather
  // than trusted, which is the whole point of the check above.
  if (order.notes?.kind !== 'wallet_topup') {
    throw new ApiError(400, 'This payment was not a wallet top-up');
  }

  const recorded = await recordTopup(readPayment(payment), wallet.id);
  if ('issue' in recorded) throw paymentIssueError(recorded.issue);
  return recorded;
}

/**
 * Credit a captured top-up to the wallet its order named, and record the
 * payment, in one database transaction. Called by the browser result above and
 * by the webhook, in either order.
 *
 * Says what is wrong instead when it cannot be credited: the account has been
 * deleted since, or the payment is in another currency. The money is recorded
 * either way, for an admin to send back.
 */
export async function recordTopup(
  payment: CapturedPayment,
  walletId: string,
): Promise<{ wallet: WalletRow; entry: WalletEntryRow } | { issue: PaymentIssue }> {
  try {
    const outcome = await prisma.$transaction(async (tx) => {
      // The lock applyEntry and account deletion both take, so the account
      // cannot be deleted between this check and the credit.
      await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${walletId} FOR UPDATE`;

      const recorded = await findCapture(tx, payment.id);
      if (recorded) return { already: true as const, issue: recorded.issue };

      const wallet = await tx.wallet.findUnique({
        where: { id: walletId },
        select: { currency: true, user: { select: { email: true } } },
      });
      const issue: PaymentIssue | null = !wallet || isDeletedAccount(wallet.user)
        ? 'ORDER_CLOSED'
        : wallet.currency !== payment.currency ? 'WRONG_AMOUNT' : null;

      if (!(await saveCapture(tx, payment, wallet ? { walletId } : {}, issue))) {
        return { already: true as const, issue: null };
      }
      if (issue) return { already: false as const, issue };

      const amount = credits(Number(payment.amountPaise) / 100);
      const credited = await applyEntry(tx, {
        walletId,
        type: 'TOPUP',
        delta: amount,
        note: `Added ₹${amount.toLocaleString('en-IN')}`,
        razorpayPaymentId: payment.id,
        razorpayOrderId: payment.orderId,
      });
      return { already: false as const, issue: null, credited };
    });

    if (!outcome.already && outcome.issue) alertPaymentIssue(payment, outcome.issue);
    if (outcome.issue) return { issue: outcome.issue };
    if ('credited' in outcome && outcome.credited) return outcome.credited;
    return creditedAlready(walletId, payment.id);
  } catch (e) {
    // The unique index on razorpayPaymentId fired, so this payment was credited
    // before captures were recorded. That is a retry, not an error the shopper
    // should see.
    if (isDuplicatePayment(e)) return creditedAlready(walletId, payment.id);
    throw e;
  }
}

// Already credited: hand back the wallet as it stands, which is the answer the
// shopper was asking for.
async function creditedAlready(walletId: string, paymentId: string) {
  const [wallet, entry] = await Promise.all([
    prisma.wallet.findUniqueOrThrow({ where: { id: walletId } }),
    prisma.walletEntry.findUnique({ where: { razorpayPaymentId: paymentId } }),
  ]);
  // Recorded, but with no credit behind it: never answer as if there were one.
  if (!entry || entry.walletId !== walletId) return { issue: 'UNKNOWN_ORDER' as const };
  return { wallet, entry };
}

/** P2002 on razorpayPaymentId: this payment is already on the ledger. */
function isDuplicatePayment(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null &&
    (e as { code?: string }).code === 'P2002' &&
    JSON.stringify((e as { meta?: unknown }).meta ?? '').includes('razorpayPaymentId')
  );
}

/**
 * Spend credits.
 *
 * WRITTEN AND TESTED, BUT NOTHING CALLS IT YET. Paying for an order in credits
 * changes escrow (there is no Razorpay capture to hold), refunds (they would
 * have to come back as credits, not to a card) and the 2% fee basis. That is
 * its own piece of work, and shipping half of it would leave orders that
 * settlement does not know how to finish.
 *
 * Takes an optional `tx` so that, when checkout does call it, the spend and the
 * order can commit or fail together. A wallet debited for an order that was
 * never created is the worst outcome available here.
 */
export async function spend(
  userId: string,
  amount: number,
  note: string,
  tx?: Prisma.TransactionClient,
) {
  const value = credits(amount);
  if (!(value > 0)) throw new ApiError(400, 'Enter an amount to spend');

  const wallet = await getWallet(userId);
  const run = (client: Prisma.TransactionClient) =>
    applyEntry(client, { walletId: wallet.id, type: 'SPEND', delta: -value, note });

  return tx ? run(tx) : prisma.$transaction(run);
}

/**
 * A page of the statement, newest first.
 *
 * Cursor-paged rather than offset-paged: a statement grows at the end a shopper
 * is reading from, so an offset shifts under them between pages and repeats a
 * row.
 */
export async function listEntries(userId: string, limit = 25, cursor?: string) {
  const wallet = await getWallet(userId);

  const entries = await prisma.walletEntry.findMany({
    where: { walletId: wallet.id },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 100) + 1, // one extra, to detect a next page
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const capped = Math.min(Math.max(limit, 1), 100);
  const hasMore = entries.length > capped;

  return {
    entries: hasMore ? entries.slice(0, capped) : entries,
    nextCursor: hasMore ? entries[capped - 1].id : null,
  };
}
