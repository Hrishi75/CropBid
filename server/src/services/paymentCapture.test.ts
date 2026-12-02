// =============================================================================
// Recording captured payments, against a real Postgres
// =============================================================================
// Razorpay is faked; the rows are real. What has to hold:
//
//   1. A VALID SIGNATURE IS NOT A CAPTURE. An authorised payment signs just the
//      same, so nothing is marked paid until Razorpay says captured, and an
//      answer we could not get is "still confirming", never "paid".
//   2. Nothing is marked paid for the wrong amount or currency.
//   3. Every capture leaves a row: a second payment, one for a closed deal, one
//      for the wrong amount, one we cannot place. A repeat report adds none.
//   4. A top-up whose page was closed is credited from the webhook, once,
//      however the webhook and the page arrive, and never to a deleted account.
//   5. If we cannot find out what a payment was for, the webhook fails so
//      Razorpay sends it again. It never answers "received" and drops it.
//
// The races run ten rounds. A single round can pass by accident.
// =============================================================================

import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../config', async (original) => {
  const { config } = await original<typeof import('../config')>();
  return { config: { ...config, paymentAccount: 'razorpay', razorpay: { keyId: 'test_key', keySecret: 'test_secret', webhookSecret: 'hook_secret' }, cashfree: { clientId: 'cf_id', clientSecret: 'cf_secret', environment: 'sandbox' } } };
});

const { orders, payments } = vi.hoisted(() => ({
  orders: { create: vi.fn(), fetch: vi.fn() },
  payments: { fetch: vi.fn() },
}));
vi.mock('razorpay', () => ({ default: class { orders = orders; payments = payments; } }));

vi.mock('./notification.helpers', () => ({
  notifyAdminsPaymentIssue: vi.fn(() => Promise.resolve()),
  notifyAdminsRetailOverpaid: vi.fn(() => Promise.resolve()),
  notifySellersMissingPayoutDetails: vi.fn(() => Promise.resolve()),
}));

import { prisma } from '../lib/prisma';
import { notifyAdminsPaymentIssue, notifyAdminsRetailOverpaid } from './notification.helpers';
import { handleWebhook, verifyPayment } from './payment.service';
import { verifyTopup } from './wallet.service';
import { paiseFromSubunits } from '../payments/amounts';
import { deletedAccountEmail } from '../utils/deletedAccount';

const BUYER = 'pc-buyer';
const FARM = 'pc-farm';
const ALL = [BUYER, FARM];
const PROFILE = `${FARM}-profile`;
const ORDER = 'order_pc_1';

let lotId = '';

async function clean() {
  const lots = await prisma.listing.findMany({ where: { farmerId: PROFILE }, select: { id: true } });
  const lotIds = lots.map((l) => l.id);
  await prisma.paymentCapture.deleteMany({ where: { providerPaymentId: { startsWith: 'pay_pc' } } });
  await prisma.auditLog.deleteMany({ where: { action: 'retail_payment.overpaid', entityId: { startsWith: 'pc-' } } });
  await prisma.transaction.deleteMany({ where: { listingId: { in: lotIds } } });
  await prisma.retailPayment.deleteMany({ where: { buyerId: { in: ALL } } });
  await prisma.retailOrder.deleteMany({ where: { buyerId: { in: ALL } } });
  await prisma.bid.deleteMany({ where: { listingId: { in: lotIds } } });
  await prisma.listing.deleteMany({ where: { id: { in: lotIds } } });
  await prisma.user.deleteMany({ where: { id: { in: ALL } } });
}

beforeEach(async () => {
  vi.clearAllMocks();
  orders.fetch.mockRejectedValue({ statusCode: 400 }); // Razorpay knows no such order
  await clean();
  await prisma.user.create({
    data: { id: BUYER, name: 'Buyer', email: `${BUYER}@test.local`, password: 'x', role: 'BUYER', phone: '9800000501' },
  });
  await prisma.user.create({
    data: {
      id: FARM, name: 'Farmer', email: `${FARM}@test.local`, password: 'x', role: 'FARMER', phone: '9800000502',
      farmerProfile: { create: { id: PROFILE, state: 'Maharashtra', status: 'APPROVED' } },
    },
  });
  const lot = await prisma.listing.create({
    data: {
      farmerId: PROFILE, cropName: 'PC Wheat', quantity: 10, remainingQuantity: 10, unit: 'QUINTAL',
      qualityGrade: 'A', pricePerUnitMin: 2000, pricePerUnitMax: 2500, location: 'Wardha', state: 'Maharashtra',
    },
  });
  lotId = lot.id;
});

afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

type Status = 'AWAITING_PAYMENT' | 'ESCROW' | 'RELEASED' | 'CANCELLED' | 'REFUNDED';

async function deal(over: {
  paymentStatus?: Status; razorpayOrderId?: string | null; razorpayPaymentId?: string;
  freightPaidBy?: 'FARMER' | 'SPLIT' | 'BUYER'; freightQuote?: number; retailOrderId?: string; totalAmount?: number;
} = {}) {
  const totalAmount = over.totalAmount ?? 2200;
  const bid = await prisma.bid.create({
    data: { listingId: lotId, buyerId: BUYER, bidPricePerUnit: totalAmount, quantity: 1, totalAmount, status: 'ACCEPTED' },
  });
  return prisma.transaction.create({
    data: {
      listingId: lotId, bidId: bid.id, farmerId: FARM, buyerId: BUYER,
      finalPricePerUnit: totalAmount, totalAmount, platformFeeAmount: totalAmount * 0.02,
      paymentStatus: 'AWAITING_PAYMENT', deliveryStatus: 'PENDING', razorpayOrderId: ORDER,
      ...over,
    },
  });
}

/** What Razorpay answers when asked about a payment. */
function razorpaySays(over: Record<string, unknown> = {}) {
  payments.fetch.mockImplementation(async (id: string) => ({
    id, order_id: ORDER, status: 'captured', amount: 220_000, currency: 'INR', ...over,
  }));
}

const sign = (orderId: string, paymentId: string) =>
  crypto.createHmac('sha256', 'test_secret').update(`${orderId}|${paymentId}`).digest('hex');

const fromBrowser = (paymentId: string, orderId = ORDER) =>
  verifyPayment(BUYER, orderId, paymentId, sign(orderId, paymentId));

function fromWebhook(entity: Record<string, unknown>, event = 'payment.captured') {
  const body = Buffer.from(JSON.stringify({
    event, payload: { payment: { entity: { status: 'captured', currency: 'INR', amount: 220_000, order_id: ORDER, ...entity } } },
  }));
  const sig = crypto.createHmac('sha256', 'hook_secret').update(body).digest('hex');
  return handleWebhook('razorpay', body, (name) => (name === 'x-razorpay-signature' ? sig : undefined));
}

const captureOf = (id: string) => prisma.paymentCapture.findFirst({ where: { providerPaymentId: id } });
const statusOf = async (id: string) => (await prisma.transaction.findUniqueOrThrow({ where: { id } })).paymentStatus;

describe('a trade deal is paid only by a captured payment', () => {
  it('marks it paid and records the capture', async () => {
    const tx = await deal();
    razorpaySays();

    await fromBrowser('pay_pc_1');

    expect(await statusOf(tx.id)).toBe('ESCROW');
    expect(await captureOf('pay_pc_1')).toMatchObject({
      paymentAccount: 'razorpay', providerOrderId: ORDER, amountPaise: 220_000n, currency: 'INR',
      transactionId: tx.id, issue: null, issueAmountPaise: null,
    });
  });

  // The P0: a correct signature on a payment whose money was only reserved.
  it.each(['created', 'authorized'])('does not mark it paid while the payment is %s', async (status) => {
    const tx = await deal();
    razorpaySays({ status });

    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_PENDING' });

    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');
    expect(await captureOf('pay_pc_1')).toBeNull();
  });

  it.each(['failed', 'refunded'])('does not mark it paid by a %s payment', async (status) => {
    const tx = await deal();
    razorpaySays({ status });
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_NOT_CAPTURED' });
    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');
  });

  it('says "still confirming" when Razorpay cannot be asked, and the webhook finishes it', async () => {
    const tx = await deal();
    payments.fetch.mockRejectedValue(new Error('network'));

    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 503, code: 'PAYMENT_PENDING' });
    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');

    await fromWebhook({ id: 'pay_pc_1' });
    expect(await statusOf(tx.id)).toBe('ESCROW');

    // The page asks again after the webhook: an answer, without asking Razorpay.
    const { kind } = await fromBrowser('pay_pc_1');
    expect(kind).toBe('transaction');
    expect(payments.fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a payment Razorpay says belongs to another order', async () => {
    const tx = await deal();
    razorpaySays({ order_id: 'order_someone_else' });
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 400 });
    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');
  });

  it('expects the buyer’s share of delivery as well as the goods', async () => {
    const tx = await deal({ freightPaidBy: 'SPLIT', freightQuote: 801 }); // ₹2,200 + ₹400.50
    await fromWebhook({ id: 'pay_pc_1', amount: 260_050 });
    expect(await statusOf(tx.id)).toBe('ESCROW');
  });
});

describe('money that does not match what we asked for', () => {
  it.each([
    ['a rupee short', { amount: 219_900 }],
    ['a paisa over', { amount: 220_001 }],
    ['in another currency', { currency: 'USD' }],
  ])('%s is recorded and marks nothing paid', async (_name, wrong) => {
    const tx = await deal();
    razorpaySays(wrong);

    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_NEEDS_REVIEW' });

    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'WRONG_AMOUNT', transactionId: tx.id });
    // Asked again: the same answer, not a second record or a paid deal.
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ code: 'PAYMENT_NEEDS_REVIEW' });
    expect(await prisma.paymentCapture.count({ where: { transactionId: tx.id } })).toBe(1);
    expect(notifyAdminsPaymentIssue).toHaveBeenCalledTimes(1);
  });
});

describe('money for something that did not need it', () => {
  it.each([
    ['ESCROW', 'DUPLICATE'], ['RELEASED', 'DUPLICATE'],
    ['CANCELLED', 'ORDER_CLOSED'], ['REFUNDED', 'ORDER_CLOSED'],
  ] as const)('a payment for a deal that is %s is kept as %s', async (paymentStatus, issue) => {
    const tx = await deal({ paymentStatus, razorpayPaymentId: 'pay_first' });

    await fromWebhook({ id: 'pay_pc_2' });
    await fromWebhook({ id: 'pay_pc_2' }, 'order.paid'); // the other event for the same payment

    expect(await statusOf(tx.id)).toBe(paymentStatus);
    expect(await prisma.paymentCapture.count({ where: { providerPaymentId: 'pay_pc_2' } })).toBe(1);
    expect(await captureOf('pay_pc_2')).toMatchObject({ issue, issueAmountPaise: 220_000n, transactionId: tx.id });
    expect(notifyAdminsPaymentIssue).toHaveBeenCalledTimes(1);
  });

  // The webhook records a second payment first; the page asking afterwards
  // hears the same answer it would have got by arriving first.
  it('tells the page about a second payment the webhook recorded first', async () => {
    await deal({ paymentStatus: 'ESCROW', razorpayPaymentId: 'pay_first' });
    await fromWebhook({ id: 'pay_pc_2' });
    await expect(fromBrowser('pay_pc_2')).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_NEEDS_REVIEW' });
    expect(payments.fetch).not.toHaveBeenCalled();
  });

  it('a payment that paid the deal before captures were recorded is no issue', async () => {
    await deal({ paymentStatus: 'ESCROW', razorpayPaymentId: 'pay_pc_1' });
    await fromWebhook({ id: 'pay_pc_1' });
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: null });
    expect(notifyAdminsPaymentIssue).not.toHaveBeenCalled();
  });
});

describe('money we cannot place', () => {
  // Deals, baskets and top-ups only know the razorpay* columns. Until payment
  // attempts are recorded for every account, money through another account is
  // kept under that account for an admin, never matched against those columns.
  it('is kept under its own account when it came through another one', async () => {
    await deal();
    const body = Buffer.from(JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: ORDER },
        payment: { cf_payment_id: 'pay_pc_1', payment_status: 'SUCCESS', payment_amount: 2200, payment_currency: 'INR' },
      },
    }));
    const timestamp = '1785401067911';
    const sig = crypto.createHmac('sha256', 'cf_secret').update(timestamp + body.toString('utf8')).digest('base64');
    const headers: Record<string, string> = { 'x-webhook-signature': sig, 'x-webhook-timestamp': timestamp };
    await handleWebhook('cashfree', body, (name) => headers[name]);
    await handleWebhook('cashfree', body, (name) => headers[name]);

    const rows = await prisma.paymentCapture.findMany({ where: { providerPaymentId: 'pay_pc_1' } });
    expect(rows).toMatchObject([{ paymentAccount: 'cashfree', issue: 'UNKNOWN_ORDER', transactionId: null, amountPaise: 220_000n }]);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { razorpayOrderId: ORDER } })).toMatchObject({ paymentStatus: 'AWAITING_PAYMENT' });

    // The same id through the Razorpay account is a different payment.
    await fromWebhook({ id: 'pay_pc_1' });
    expect(await prisma.paymentCapture.count({ where: { providerPaymentId: 'pay_pc_1' } })).toBe(2);
  });

  it('is refused when its signature is checked with the wrong account', async () => {
    const body = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_pc_1' } } } }));
    const sig = crypto.createHmac('sha256', 'hook_secret').update(body).digest('hex');
    await expect(handleWebhook('cashfree', body, (name) => (name === 'x-razorpay-signature' ? sig : undefined)))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(handleWebhook('stripe', body, () => sig)).rejects.toMatchObject({ statusCode: 503 });
    expect(await captureOf('pay_pc_1')).toBeNull();
  });

  it('is kept when Razorpay has no such order', async () => {
    await fromWebhook({ id: 'pay_pc_1', order_id: 'order_unknown' });
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'UNKNOWN_ORDER', providerOrderId: 'order_unknown', transactionId: null });
  });

  it('is kept when it has no order at all, as a virtual account payment may not', async () => {
    await fromWebhook({ id: 'pay_pc_1', order_id: null });
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'UNKNOWN_ORDER', providerOrderId: null });
    expect(orders.fetch).not.toHaveBeenCalled();
  });

  it('fails the webhook, so Razorpay sends it again, when we could not find out', async () => {
    orders.fetch.mockRejectedValue({ statusCode: 500 });
    await expect(fromWebhook({ id: 'pay_pc_1', order_id: 'order_unknown' })).rejects.toMatchObject({ statusCode: 503 });
    expect(await captureOf('pay_pc_1')).toBeNull();
  });

  it('refuses a payment with a part missing rather than guess', async () => {
    await expect(fromWebhook({ id: 'pay_pc_1', amount: undefined })).rejects.toMatchObject({ statusCode: 400 });
    for (const amount of [0, -1, 10.5, '12.50', 'abc', Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => paiseFromSubunits(amount)).toThrow(/incomplete/);
    }
    expect(paiseFromSubunits('22000')).toBe(22_000n);
  });

  it('ignores an event that is not a capture', async () => {
    const tx = await deal();
    await fromWebhook({ id: 'pay_pc_1' }, 'payment.authorized');
    expect(await statusOf(tx.id)).toBe('AWAITING_PAYMENT');
    expect(await captureOf('pay_pc_1')).toBeNull();
  });
});

describe('a basket', () => {
  // ₹130 and ₹204, one payment.
  async function basket(id: string, razorpayOrderId: string, orderIds: string[]) {
    const rows = await prisma.retailOrder.findMany({ where: { id: { in: orderIds } } });
    return prisma.retailPayment.create({
      data: {
        id, buyerId: BUYER, razorpayOrderId, currency: 'INR',
        amount: rows.reduce((sum, o) => sum + o.totalAmount, 0),
        orders: { connect: orderIds.map((o) => ({ id: o })) },
      },
    });
  }

  beforeEach(async () => {
    for (const [id, itemsTotal, deliveryFee] of [['pc-a', 100, 30], ['pc-b', 204, 0]] as const) {
      await prisma.retailOrder.create({
        data: { id, buyerId: BUYER, sellerId: FARM, itemsTotal, deliveryFee, totalAmount: itemsTotal + deliveryFee, currency: 'INR' },
      });
      await deal({ retailOrderId: id, razorpayOrderId: null, totalAmount: itemsTotal });
    }
  });

  const paid = async () => (await prisma.retailOrder.findMany({ where: { buyerId: BUYER }, orderBy: { id: 'asc' } })).map((o) => o.paidAt !== null);

  it('pays every order it covers', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    await fromWebhook({ id: 'pay_pc_1', amount: 33_400 });
    expect(await paid()).toEqual([true, true]);
    expect(await captureOf('pay_pc_1')).toMatchObject({ retailPaymentId: 'pc-pay', issue: null });
    expect(await prisma.transaction.count({ where: { buyerId: BUYER, paymentStatus: 'ESCROW' } })).toBe(2);
  });

  it('pays nothing for the wrong amount, and records it', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    razorpaySays({ amount: 13_000 });
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ code: 'PAYMENT_NEEDS_REVIEW' });
    expect(await paid()).toEqual([false, false]);
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'WRONG_AMOUNT' });
  });

  it('does not mark anything paid while the payment is only authorised', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    razorpaySays({ amount: 33_400, status: 'authorized' });
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ code: 'PAYMENT_PENDING' });
    expect(await paid()).toEqual([false, false]);
  });

  it('records only the share for an order another payment already paid', async () => {
    await basket('pc-alone', 'order_pc_2', ['pc-a']);
    await basket('pc-both', ORDER, ['pc-a', 'pc-b']);
    await fromWebhook({ id: 'pay_pc_1', order_id: 'order_pc_2', amount: 13_000 });
    await fromWebhook({ id: 'pay_pc_2', amount: 33_400 });

    expect(await paid()).toEqual([true, true]);
    expect(await captureOf('pay_pc_2')).toMatchObject({ issue: 'DUPLICATE', amountPaise: 33_400n, issueAmountPaise: 13_000n });
    expect(notifyAdminsRetailOverpaid).toHaveBeenCalledTimes(1);
    expect(notifyAdminsPaymentIssue).not.toHaveBeenCalled();
  });

  // Every order called off while the checkout was open, then the webhook
  // records the payment before the page asks. The page must not hear "paid".
  it('tells the page the money bought nothing when every order was cancelled, whichever arrives first', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    await prisma.retailOrder.updateMany({ where: { buyerId: BUYER }, data: { cancelledAt: new Date() } });
    razorpaySays({ amount: 33_400 });

    await fromWebhook({ id: 'pay_pc_1', amount: 33_400 });
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'ORDER_CLOSED', issueAmountPaise: 33_400n });
    await expect(fromBrowser('pay_pc_1')).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_NEEDS_REVIEW' });
    expect(payments.fetch).not.toHaveBeenCalled();
  });

  // One order of two was already paid: the rest still bought something, so
  // the page shows the orders rather than an error.
  it('still answers the page with the orders when only part of the payment needs checking', async () => {
    await basket('pc-alone', 'order_pc_2', ['pc-a']);
    await basket('pc-both', ORDER, ['pc-a', 'pc-b']);
    await fromWebhook({ id: 'pay_pc_1', order_id: 'order_pc_2', amount: 13_000 });
    await fromWebhook({ id: 'pay_pc_2', amount: 33_400 });

    const answer = await fromBrowser('pay_pc_2');
    expect(answer.kind).toBe('retailPayment');
  });

  it('records a second payment on the same checkout in full', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    await fromWebhook({ id: 'pay_pc_1', amount: 33_400 });
    await fromWebhook({ id: 'pay_pc_2', amount: 33_400 });
    expect(await captureOf('pay_pc_2')).toMatchObject({ issue: 'DUPLICATE', issueAmountPaise: 33_400n });
  });

  // Two different payments for ONE checkout (a retry, and a late success on
  // the first try). Both reported twice, all at once.
  it('two payments on one checkout: one pays, one is owed back in full, ten rounds', async () => {
    await basket('pc-pay', ORDER, ['pc-a', 'pc-b']);
    for (let i = 0; i < 10; i++) {
      const ids = [`pay_pc_m${i}`, `pay_pc_n${i}`];
      await Promise.all([...ids, ...ids].map((id) => fromWebhook({ id, amount: 33_400 })));
      const rows = await prisma.paymentCapture.findMany({ where: { providerPaymentId: { in: ids } } });
      expect(rows.map((c) => `${c.issue} ${c.issueAmountPaise}`).sort()).toEqual(['DUPLICATE 33400', 'null null']);
      const payment = await prisma.retailPayment.findUniqueOrThrow({ where: { id: 'pc-pay' } });
      expect(payment.razorpayPaymentId).toBe(rows.find((c) => c.issue === null)!.providerPaymentId);
      // Recorded as one second payment, not as orders another payment had paid.
      expect(await prisma.auditLog.count({ where: { action: 'retail_payment.overpaid', entityId: 'pc-pay' } })).toBe(0);

      await prisma.paymentCapture.deleteMany({ where: { providerPaymentId: { in: ids } } });
      await prisma.retailPayment.update({ where: { id: 'pc-pay' }, data: { paidAt: null, razorpayPaymentId: null } });
      await prisma.retailOrder.updateMany({ where: { buyerId: BUYER }, data: { paidAt: null } });
      await prisma.transaction.updateMany({ where: { buyerId: BUYER }, data: { paymentStatus: 'AWAITING_PAYMENT', razorpayPaymentId: null } });
    }
  }, 30_000);

  // Two payments sharing both orders, in opposite orders: one wins, the other
  // is owed back, and neither waits on the other for ever.
  it('two overlapping baskets paid together: one pays, one is owed back, ten rounds', async () => {
    await basket('pc-one', ORDER, ['pc-a', 'pc-b']);
    await basket('pc-two', 'order_pc_2', ['pc-b', 'pc-a']);
    for (let i = 0; i < 10; i++) {
      await Promise.all([
        fromWebhook({ id: `pay_pc_x${i}`, amount: 33_400 }),
        fromWebhook({ id: `pay_pc_y${i}`, order_id: 'order_pc_2', amount: 33_400 }),
      ]);
      expect(await paid()).toEqual([true, true]);
      const rows = await prisma.paymentCapture.findMany({ where: { providerPaymentId: { in: [`pay_pc_x${i}`, `pay_pc_y${i}`] } } });
      expect(rows.map((c) => c.issue).sort()).toEqual(['DUPLICATE', null]);

      await prisma.paymentCapture.deleteMany({ where: { providerPaymentId: { startsWith: 'pay_pc' } } });
      await prisma.retailPayment.updateMany({ where: { buyerId: BUYER }, data: { paidAt: null, razorpayPaymentId: null } });
      await prisma.retailOrder.updateMany({ where: { buyerId: BUYER }, data: { paidAt: null } });
      await prisma.transaction.updateMany({ where: { buyerId: BUYER }, data: { paymentStatus: 'AWAITING_PAYMENT', razorpayPaymentId: null } });
    }
  }, 30_000);
});

describe('the page and the webhook together', () => {
  it('record one capture and pay the deal once, ten rounds', async () => {
    razorpaySays();
    for (let i = 0; i < 10; i++) {
      const tx = await deal();
      const id = `pay_pc_r${i}`;
      await Promise.all([fromBrowser(id), fromWebhook({ id }), fromWebhook({ id }, 'order.paid')]);
      expect(await statusOf(tx.id)).toBe('ESCROW');
      const rows = await prisma.paymentCapture.findMany({ where: { transactionId: tx.id } });
      expect(rows.map((c) => c.issue)).toEqual([null]);
      await prisma.paymentCapture.deleteMany({ where: { transactionId: tx.id } });
      await prisma.transaction.delete({ where: { id: tx.id } });
    }
    expect(notifyAdminsPaymentIssue).not.toHaveBeenCalled();
  }, 30_000);

  // Two different payments for one deal: exactly one pays it and the other is
  // recorded as owed back, never both paying or both lost.
  it('two payments for one deal: one pays, one is owed back, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      const tx = await deal();
      await Promise.all([fromWebhook({ id: `pay_pc_a${i}` }), fromWebhook({ id: `pay_pc_b${i}` })]);
      const rows = await prisma.paymentCapture.findMany({ where: { transactionId: tx.id } });
      expect(rows.map((c) => c.issue).sort()).toEqual(['DUPLICATE', null]);
      const payer = rows.find((c) => c.issue === null)!;
      expect((await prisma.transaction.findUniqueOrThrow({ where: { id: tx.id } })).razorpayPaymentId).toBe(payer.providerPaymentId);
      await prisma.paymentCapture.deleteMany({ where: { transactionId: tx.id } });
      await prisma.transaction.delete({ where: { id: tx.id } });
    }
  }, 30_000);
});

describe('a wallet top-up', () => {
  const TOPUP = 'order_pc_topup';
  let walletId = '';

  beforeEach(async () => {
    walletId = (await prisma.wallet.create({ data: { userId: BUYER } })).id;
    orders.fetch.mockImplementation(async (id: string) => ({ id, amount: 10000, currency: 'INR', notes: { kind: 'wallet_topup', walletId } }));
    razorpaySays({ order_id: TOPUP, amount: 50_000 });
  });

  const balance = async () => (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balance;
  const topupWebhook = (id: string, over = {}) => fromWebhook({ id, order_id: TOPUP, amount: 50_000, ...over });
  const topupPage = (id: string) => verifyTopup(BUYER, TOPUP, id, sign(TOPUP, id));

  // The P0: paid for, page closed, never credited.
  it('is credited from the webhook when the page never came back', async () => {
    await topupWebhook('pay_pc_1');
    expect(await balance()).toBe(500);
    expect(await captureOf('pay_pc_1')).toMatchObject({ walletId, issue: null, amountPaise: 50_000n });
  });

  it('is credited once when the page comes back afterwards', async () => {
    await topupWebhook('pay_pc_1');
    const { wallet, entry } = await topupPage('pay_pc_1');
    expect(wallet.balance).toBe(500);
    expect(entry.razorpayPaymentId).toBe('pay_pc_1');
    expect(await balance()).toBe(500);
  });

  it('is credited once when both arrive together, ten rounds', async () => {
    for (let i = 1; i <= 10; i++) {
      const id = `pay_pc_t${i}`;
      await Promise.all([topupWebhook(id), topupPage(id), topupWebhook(id)]);
      expect(await balance()).toBe(500 * i);
      expect(await prisma.walletEntry.count({ where: { walletId } })).toBe(i);
    }
  }, 30_000);

  it('is not credited to an account deleted since, but is kept', async () => {
    await prisma.user.update({ where: { id: BUYER }, data: { email: deletedAccountEmail(BUYER) } });
    await topupWebhook('pay_pc_1');
    expect(await balance()).toBe(0);
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'ORDER_CLOSED', walletId });
  });

  it('is kept when the wallet is gone altogether', async () => {
    await prisma.wallet.delete({ where: { id: walletId } });
    await topupWebhook('pay_pc_1');
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'ORDER_CLOSED', walletId: null });
  });

  it('is not credited in another currency', async () => {
    await topupWebhook('pay_pc_1', { currency: 'USD' });
    expect(await balance()).toBe(0);
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'WRONG_AMOUNT', walletId });
    razorpaySays({ order_id: TOPUP, amount: 50_000, currency: 'USD' });
    // The reason it was recorded with, not a vaguer one.
    await expect(topupPage('pay_pc_1')).rejects.toThrow(/not for the amount due/);
  });

  it('an order that is not a top-up credits nobody', async () => {
    orders.fetch.mockResolvedValue({ amount: 10000, currency: 'INR', id: TOPUP, notes: { walletId } });
    await topupWebhook('pay_pc_1');
    expect(await balance()).toBe(0);
    expect(await captureOf('pay_pc_1')).toMatchObject({ issue: 'UNKNOWN_ORDER', walletId: null });
  });
});
