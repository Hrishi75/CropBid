// =============================================================================
// What a seller is owed, and the records that say so, on a real Postgres
// =============================================================================
// What has to hold:
//
//   1. What a seller is due cannot change after the buyer confirms: a carrier
//      cannot be booked on a released deal, however the two race.
//   2. A household lot never pays for freight, even with a carrier booked.
//   3. The seller is told "due", never "sent", and no figure when their share
//      of delivery was never priced.
//   4. A released deal stays in the sellers-to-pay queue until one payment is
//      recorded, once, with a note when it is not what the deal works out to.
//   5. A seller with one of those cannot delete their account, and can after.
//   6. A payment to check is dealt with once, and both records are audited.
//   7. Money recorded against demo data or an account stops a delete.
// =============================================================================

import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('./notification.service', () => ({ createNotification: vi.fn(() => Promise.resolve({})), pushNotification: vi.fn() }));

import { prisma } from '../lib/prisma';
import { createNotification } from './notification.service';
import { deleteAccount } from './auth.service';
import { countAttentionItems, deleteUser, getAttentionItems, previewDemoData, purgeDemoData } from './admin.service';
import { bookShipment } from './logistics.service';
import {
  listPaymentIssues, listSellersToPay, recordSellerPayment, resolvePaymentIssue, sellerDue,
} from './money.service';
import { freightSummary, getTransaction, refundTransaction, updateDeliveryStatus } from './transaction.service';

const ADMIN = 'mn-admin';
const BUYER = 'mn-buyer';
const FARM = 'mn-farm';
const ALL = [ADMIN, BUYER, FARM];
const PROFILE = `${FARM}-profile`;
const PASSWORD = 'password123';
const ACTOR = { userId: ADMIN, role: 'ADMIN' };

let lotId = '';
let partnerId = '';

async function clean() {
  const lots = await prisma.listing.findMany({ where: { farmerId: PROFILE }, select: { id: true } });
  const deals = await prisma.transaction.findMany({ where: { listingId: { in: lots.map((l) => l.id) } }, select: { id: true } });
  const dealIds = deals.map((d) => d.id);
  await prisma.auditLog.deleteMany({ where: { actorId: ADMIN } });
  await prisma.paymentCapture.deleteMany({ where: { providerPaymentId: { startsWith: 'pay_mn' } } });
  await prisma.sellerPayment.deleteMany({ where: { transactionId: { in: dealIds } } });
  await prisma.shipment.deleteMany({ where: { transactionId: { in: dealIds } } });
  await prisma.transaction.deleteMany({ where: { id: { in: dealIds } } });
  await prisma.retailOrder.deleteMany({ where: { id: 'mn-order' } });
  await prisma.bid.deleteMany({ where: { listingId: { in: lots.map((l) => l.id) } } });
  await prisma.listing.deleteMany({ where: { id: { in: lots.map((l) => l.id) } } });
  await prisma.logisticsPartner.deleteMany({ where: { name: 'MN Test Carrier' } });
  await prisma.user.deleteMany({ where: { id: { in: ALL } } });
}

beforeEach(async () => {
  vi.clearAllMocks();
  await clean();
  await prisma.user.create({ data: { id: ADMIN, name: 'Ops', email: `${ADMIN}@test.local`, password: 'x', role: 'ADMIN' } });
  await prisma.user.create({ data: { id: BUYER, name: 'Buyer', email: `${BUYER}@test.local`, password: 'x', role: 'BUYER' } });
  await prisma.user.create({
    data: {
      id: FARM, name: 'Farmer', email: `${FARM}@test.local`, password: await bcrypt.hash(PASSWORD, 4), role: 'FARMER',
      farmerProfile: { create: { id: PROFILE, state: 'Maharashtra', status: 'APPROVED', payoutUpiId: 'farmer@upi' } },
    },
  });
  const lot = await prisma.listing.create({
    data: {
      farmerId: PROFILE, cropName: 'MN Wheat', quantity: 10, remainingQuantity: 10, unit: 'QUINTAL',
      qualityGrade: 'A', pricePerUnitMin: 2000, pricePerUnitMax: 2500, location: 'Wardha', state: 'Maharashtra',
    },
  });
  lotId = lot.id;
  const partner = await prisma.logisticsPartner.create({
    data: {
      name: 'MN Test Carrier', type: 'TRUCKING', coverageRegions: ['Maharashtra'], coverageCountries: ['India'],
      vehicleTypes: ['10-ton truck'], minQuantityKg: 0, maxQuantityKg: 1_000_000, costPerKmPerKg: 0.01,
      avgDeliveryDays: 2, contactEmail: 'c@test.local', contactPhone: '1',
    },
  });
  partnerId = partner.id;
});

afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

// ₹10,000 of goods, ₹200 fee. A booking costs ₹800.
async function deal(over: {
  paymentStatus?: 'AWAITING_PAYMENT' | 'ESCROW' | 'RELEASED'; deliveryStatus?: 'PENDING' | 'DELIVERED' | 'CONFIRMED';
  freightPaidBy?: 'FARMER' | 'SPLIT' | 'BUYER'; freightQuote?: number; retailOrderId?: string;
} = {}) {
  const bid = await prisma.bid.create({
    data: { listingId: lotId, buyerId: BUYER, bidPricePerUnit: 10_000, quantity: 1, totalAmount: 10_000, status: 'ACCEPTED' },
  });
  return prisma.transaction.create({
    data: {
      listingId: lotId, bidId: bid.id, farmerId: FARM, buyerId: BUYER,
      finalPricePerUnit: 10_000, totalAmount: 10_000, platformFeeAmount: 200,
      paymentStatus: 'ESCROW', deliveryStatus: 'DELIVERED', ...over,
    },
  });
}
const released = (over = {}) => deal({ paymentStatus: 'RELEASED', deliveryStatus: 'CONFIRMED', ...over });

const household = async () => {
  await prisma.retailOrder.create({
    data: { id: 'mn-order', buyerId: BUYER, sellerId: FARM, itemsTotal: 10_000, deliveryFee: 0, totalAmount: 10_000, currency: 'INR' },
  });
  return 'mn-order';
};

const book = (transactionId: string) => bookShipment({
  transactionId, logisticsPartnerId: partnerId, pickupLocation: 'Wardha', deliveryLocation: 'Nagpur',
  pickupDate: new Date().toISOString(), distanceKm: 80, totalWeightKg: 1_000, vehicleType: '10-ton truck',
}, ACTOR);

const read = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id }, include: { shipment: true, sellerPayment: true } });

/** What the seller was told when the buyer confirmed. */
const toldSeller = () => vi.mocked(createNotification).mock.calls
  .map(([n]) => n).filter((n) => n.type === 'PAYMENT_RELEASED').map((n) => `${n.title}. ${n.message}`);

describe('what a seller is due is fixed once the buyer confirms', () => {
  it('refuses to book a carrier on a released deal', async () => {
    const tx = await released();
    await expect(book(tx.id)).rejects.toMatchObject({ statusCode: 409, code: 'DEAL_RELEASED' });
    expect((await read(tx.id)).shipment).toBeNull();
  });

  // The moment a race rarely lands on, held open on purpose: the release is
  // written but not committed. A booking that does not wait for it reads the
  // deal as still in escrow and books a carrier the seller was never told of.
  it('a booking waits for a release in progress, then is refused', async () => {
    const tx = await deal();
    let commit = () => {};
    const held = new Promise<void>((resolve) => { commit = resolve; });
    let written = () => {};
    const isWritten = new Promise<void>((resolve) => { written = resolve; });
    const release = prisma.$transaction(async (db) => {
      await db.transaction.update({ where: { id: tx.id }, data: { paymentStatus: 'RELEASED' } });
      written();
      await held;
    });
    await isWritten;

    const booking = book(tx.id).then(() => 'booked', (e: { code?: string }) => e.code);
    await new Promise((resolve) => setTimeout(resolve, 200));
    commit();
    await release;

    expect(await booking).toBe('DEAL_RELEASED');
    expect((await read(tx.id)).shipment).toBeNull();
  });

  // Whichever lands first: a booking before the release is counted in what the
  // seller is told, and one after it never happens.
  it('booking raced against confirming always leaves the figure the seller was told, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      const tx = await deal();
      vi.mocked(createNotification).mockClear();
      const [booked] = await Promise.allSettled([book(tx.id), updateDeliveryStatus(tx.id, BUYER, 'CONFIRMED')]);
      const now = await read(tx.id);
      expect(now.paymentStatus).toBe('RELEASED');
      expect(now.shipment !== null).toBe(booked.status === 'fulfilled');
      expect(toldSeller()).toEqual([now.shipment
        ? expect.stringContaining('INR 9,000 is now due')
        : expect.stringContaining('will confirm the delivery charge')]);
    }
  }, 30_000);

  it('says due, never sent or released', async () => {
    const tx = await deal({ freightPaidBy: 'SPLIT', freightQuote: 1_000 });
    await updateDeliveryStatus(tx.id, BUYER, 'CONFIRMED');
    expect(toldSeller()).toHaveLength(1);
    expect(toldSeller()[0]).toContain('INR 9,300 is now due'); // 10,000 - 200 - 500
    expect(toldSeller()[0]).not.toMatch(/released|sent|your account/i);
  });

  it('gives no figure when the seller’s delivery share was never priced, and one when they owe none', async () => {
    const theirs = await deal();
    await updateDeliveryStatus(theirs.id, BUYER, 'CONFIRMED');
    expect(toldSeller()[0]).not.toMatch(/\d/);

    vi.mocked(createNotification).mockClear();
    const buyers = await deal({ freightPaidBy: 'BUYER' });
    await updateDeliveryStatus(buyers.id, BUYER, 'CONFIRMED');
    expect(toldSeller()[0]).toContain('INR 9,800 is now due');
  });
});

describe('a household lot', () => {
  it('never pays for freight, even with a carrier booked for it', async () => {
    const tx = await deal({ retailOrderId: await household() });
    await book(tx.id);
    const now = await read(tx.id);
    expect(now.shipment!.transportCost).toBe(800); // ops still see the cost

    expect(freightSummary(now)).toMatchObject({ sellerShare: 0, buyerShare: 0, sellerReceives: 9_800, buyerPays: 10_000 });
    expect((await getTransaction(tx.id, FARM, 'FARMER')).freight.sellerReceives).toBe(9_800);

    await updateDeliveryStatus(tx.id, BUYER, 'CONFIRMED');
    expect(toldSeller()[0]).toContain('INR 9,800 is now due');
    expect(sellerDue(await read(tx.id))).toEqual({ amount: 9_800, freightMissing: false });
  });

  it('is still on the delivery queue, because CropBid delivers it', async () => {
    const tx = await deal({ retailOrderId: await household(), deliveryStatus: 'PENDING' });
    expect((await getAttentionItems(1000)).some((i) => i.transactionId === tx.id)).toBe(true);
  });
});

describe('sellers to pay', () => {
  const find = async (id: string) => {
    for (let page = 1; ; page++) {
      const { sellers, pagination } = await listSellersToPay(page);
      const row = sellers.find((s) => s.transactionId === id);
      if (row || page >= pagination.totalPages) return row;
    }
  };

  it('holds released deals only, with what each is due and whether it can be sent', async () => {
    const priced = await released({ freightQuote: 800 });
    const unpriced = await released();
    const held = await deal();

    expect(await find(priced.id)).toMatchObject({ due: 9_000, freightMissing: false, hasPayoutDetails: true, sellerName: 'Farmer' });
    expect(await find(unpriced.id)).toMatchObject({ due: 9_800, freightMissing: true });
    expect(await find(held.id)).toBeUndefined();
    // Whether there is somewhere to send it, never where.
    expect(JSON.stringify(await listSellersToPay(1))).not.toContain('farmer@upi');
    // Delivered already, so no longer a delivery to arrange.
    expect((await getAttentionItems(1000)).some((i) => i.transactionId === unpriced.id)).toBe(false);
  });

  it('leaves the queue once a payment is recorded, with an audit row', async () => {
    const tx = await released({ freightQuote: 800 });
    await recordSellerPayment(tx.id, ADMIN, { amount: 9_000, reference: ' UTR123 ' });

    expect(await find(tx.id)).toBeUndefined();
    expect((await read(tx.id)).sellerPayment).toMatchObject({ amountPaise: 900_000n, reference: 'UTR123', note: null, recordedById: ADMIN });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: tx.id, action: 'transaction.seller_payment.record' } });
    expect(audit).toMatchObject({ actorId: ADMIN, metadata: expect.objectContaining({ amountPaise: '900000', reference: 'UTR123' }) });
    // And a trader's read of the deal carries none of it.
    expect(JSON.stringify(await getTransaction(tx.id, FARM, 'FARMER'))).not.toContain('UTR123');
  });

  it('is recorded once when two admins record it together, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      const tx = await released({ freightQuote: 800 });
      const results = await Promise.allSettled(['A', 'B', 'C'].map((ref) =>
        recordSellerPayment(tx.id, ADMIN, { amount: 9_000, reference: ref })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ statusCode: 409 });
      expect(await prisma.auditLog.count({ where: { entityId: tx.id } })).toBe(1);
    }
  }, 30_000);

  it('asks for a note whenever the figure is not what the deal works out to', async () => {
    const priced = await released({ freightQuote: 800 });
    const pay = (id: string, amount: number, note?: string, reference: string | null = 'UTR1') =>
      recordSellerPayment(id, ADMIN, { amount, reference, note });

    await expect(pay(priced.id, 8_500)).rejects.toMatchObject({ statusCode: 400 });
    await expect(pay(priced.id, 8_500, '   ')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pay(priced.id, 0, undefined, null)).rejects.toMatchObject({ statusCode: 400 });
    await expect(pay(priced.id, 9_000, undefined, '')).rejects.toThrow(/reference/);
    await expect(pay(priced.id, -1, 'x')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pay(priced.id, Number.NaN, 'x')).rejects.toMatchObject({ statusCode: 400 });
    await expect(pay(priced.id, 10_000.01, 'x')).rejects.toThrow(/more than/);
    expect((await read(priced.id)).sellerPayment).toBeNull();

    // Nothing owed, said so: no bank reference to give.
    await pay(priced.id, 0, 'Test sale, nothing was paid', null);
    expect((await read(priced.id)).sellerPayment).toMatchObject({ amountPaise: 0n, reference: null });

    // Delivery never priced: even the plain figure needs explaining.
    const unpriced = await released();
    await expect(pay(unpriced.id, 9_800)).rejects.toThrow(/never priced/);
    await pay(unpriced.id, 9_800, 'Seller delivered it, nothing taken off');
  });

  it('refuses a deal the buyer has not confirmed', async () => {
    const tx = await deal();
    await expect(recordSellerPayment(tx.id, ADMIN, { amount: 9_800, reference: 'UTR1', note: 'x' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(recordSellerPayment('no-such-deal', ADMIN, { amount: 1, reference: 'x', note: 'x' })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('deleting a seller’s account', () => {
  it('is refused while a finished sale may still be owed, and keeps where to pay', async () => {
    await released();
    await expect(deleteAccount(FARM, PASSWORD)).rejects.toMatchObject({ statusCode: 409, code: 'SELLER_PAYMENT_DUE' });
    expect((await prisma.farmerProfile.findUniqueOrThrow({ where: { userId: FARM } })).payoutUpiId).toBe('farmer@upi');
  });

  it('goes through once the payment is recorded', async () => {
    const tx = await released({ freightQuote: 800 });
    await recordSellerPayment(tx.id, ADMIN, { amount: 9_000, reference: 'UTR1' });
    await deleteAccount(FARM, PASSWORD);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: FARM } })).name).toBe('Deleted account');
    expect((await read(tx.id)).sellerPayment).not.toBeNull();
  });

  // The buyer confirms at the same moment. Paid, or released and owed: both
  // stop the delete, so it can never slip between the two.
  it('raced against the buyer confirming, never goes through, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      const tx = await deal();
      const [gone] = await Promise.allSettled([deleteAccount(FARM, PASSWORD), updateDeliveryStatus(tx.id, BUYER, 'CONFIRMED')]);
      expect(gone.status).toBe('rejected');
      expect((await prisma.farmerProfile.findUniqueOrThrow({ where: { userId: FARM } })).payoutUpiId).toBe('farmer@upi');
      await recordSellerPayment(tx.id, ADMIN, { amount: 9_800, reference: `UTR${i}`, note: 'No delivery charge' });
    }
  }, 30_000);

  it('does not stop the buyer of the same sale', async () => {
    await prisma.user.update({ where: { id: BUYER }, data: { password: await bcrypt.hash(PASSWORD, 4) } });
    await released();
    await deleteAccount(BUYER, PASSWORD);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: BUYER } })).name).toBe('Deleted account');
  });
});

describe('payments to check', () => {
  const capture = (id: string, over = {}) => prisma.paymentCapture.create({
    data: {
      paymentAccount: 'razorpay', providerPaymentId: id, amountPaise: 1_000_000n, currency: 'INR',
      issue: 'DUPLICATE', issueAmountPaise: 400_000n, ...over,
    },
  });
  const listed = async () => {
    const all: Awaited<ReturnType<typeof listPaymentIssues>>['issues'] = [];
    for (let page = 1; ; page++) {
      const { issues, pagination } = await listPaymentIssues(page);
      all.push(...issues);
      if (page >= pagination.totalPages) return all.filter((i) => i.providerPaymentId.startsWith('pay_mn'));
    }
  };

  it('lists open ones with the amount that needs dealing with, as text', async () => {
    const tx = await deal();
    await capture('pay_mn_1', { transactionId: tx.id });
    await capture('pay_mn_2', { issue: null, issueAmountPaise: null });
    await capture('pay_mn_3', { issue: 'UNKNOWN_ORDER', issueAmountPaise: 9_007_199_254_740_993n, amountPaise: 9_007_199_254_740_993n });

    const issues = JSON.parse(JSON.stringify(await listed()));
    expect(issues).toEqual([
      expect.objectContaining({ providerPaymentId: 'pay_mn_1', amountPaise: '1000000', issueAmountPaise: '400000', forWhat: 'Deal · MN Wheat', payerName: 'Buyer' }),
      // Past what a JavaScript number can hold exactly.
      expect.objectContaining({ providerPaymentId: 'pay_mn_3', amountPaise: '9007199254740993', forWhat: 'Not known', payerName: null }),
    ]);
  });

  it('is dealt with once, with a note and an audit row, however many admins try, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      const { id } = await capture(`pay_mn_r${i}`);
      const results = await Promise.allSettled(['first', 'second', 'third'].map((note) => resolvePaymentIssue(id, ADMIN, note)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const row = await prisma.paymentCapture.findUniqueOrThrow({ where: { id } });
      const audits = await prisma.auditLog.findMany({ where: { entityId: id } });
      expect(audits).toHaveLength(1);
      expect((audits[0].metadata as { note: string }).note).toBe(row.resolutionNote);
    }
    expect(await listed()).toEqual([]);
  }, 30_000);

  it('needs a note, and refuses a payment with nothing to deal with', async () => {
    const { id } = await capture('pay_mn_1');
    await expect(resolvePaymentIssue(id, ADMIN, '  ')).rejects.toMatchObject({ statusCode: 400 });
    const fine = await capture('pay_mn_2', { issue: null, issueAmountPaise: null });
    await expect(resolvePaymentIssue(fine.id, ADMIN, 'x')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('puts one line on the dashboard for each queue, counted in its total', async () => {
    const before = await getAttentionItems(1000);
    const had = (type: string) => before.some((i) => i.type === type);
    const total = await countAttentionItems();

    await released();
    await released();
    await capture('pay_mn_1');

    const after = await getAttentionItems(1000);
    expect(after.filter((i) => i.type === 'SELLERS TO PAY')).toHaveLength(1);
    expect(after.filter((i) => i.type === 'PAYMENTS TO CHECK')).toHaveLength(1);
    expect(await countAttentionItems()).toBe(total + (had('SELLERS TO PAY') ? 0 : 1) + (had('PAYMENTS TO CHECK') ? 0 : 1));
  });
});

describe('an admin refund', () => {
  it('tells the buyer the whole amount going back, delivery share included', async () => {
    const tx = await deal({ freightPaidBy: 'SPLIT', freightQuote: 1_000 });
    await refundTransaction(tx.id);
    const told = vi.mocked(createNotification).mock.calls.map(([n]) => n).filter((n) => n.type === 'REFUND_APPROVED');
    expect(told).toEqual([expect.objectContaining({ userId: BUYER, message: 'CropBid will send back INR 10,500 for MN Wheat.' })]);
  });
});

describe('refunding a shop order lot by lot', () => {
  const told = () => vi.mocked(createNotification).mock.calls.map(([n]) => n)
    .filter((n) => n.type === 'REFUND_APPROVED').map((n) => n.message);

  // ₹30 delivery and ₹10 handling on the order, owed back once.
  async function order(lots: number) {
    await prisma.retailOrder.create({
      data: { id: 'mn-order', buyerId: BUYER, sellerId: FARM, itemsTotal: 100 * lots, deliveryFee: 30, handlingFee: 10, totalAmount: 100 * lots + 40, currency: 'INR' },
    });
    const ids: string[] = [];
    for (let i = 0; i < lots; i++) {
      const bid = await prisma.bid.create({
        data: { listingId: lotId, buyerId: BUYER, bidPricePerUnit: 100, quantity: 1, totalAmount: 100, status: 'ACCEPTED' },
      });
      ids.push((await prisma.transaction.create({
        data: {
          listingId: lotId, bidId: bid.id, farmerId: FARM, buyerId: BUYER, retailOrderId: 'mn-order',
          finalPricePerUnit: 100, totalAmount: 100, platformFeeAmount: 2, paymentStatus: 'ESCROW',
        },
      })).id);
    }
    return ids;
  }

  it('includes the order fees with the only lot', async () => {
    const [only] = await order(1);
    expect(await refundTransaction(only)).toMatchObject({ refundOwed: 140, refundFees: 40 });
    expect(told()).toEqual(["CropBid will send back INR 140 for MN Wheat, including your order's delivery and handling fees."]);
  });

  it('includes them with the last lot, never the first', async () => {
    const [first, last] = await order(2);
    await refundTransaction(first);
    await refundTransaction(last);
    expect(told()).toEqual([
      'CropBid will send back INR 100 for MN Wheat.',
      "CropBid will send back INR 140 for MN Wheat, including your order's delivery and handling fees.",
    ]);
  });

  // Both lots refunded at the same moment: the fees go with exactly one.
  it('includes them once when the last two lots are refunded together, ten rounds', async () => {
    for (let i = 0; i < 10; i++) {
      vi.mocked(createNotification).mockClear();
      const ids = await order(2);
      const results = await Promise.all(ids.map((id) => refundTransaction(id)));
      expect(results.map((r) => r.refundFees).sort()).toEqual([0, 40]);
      expect(told().filter((m) => m.includes('fees'))).toHaveLength(1);
      await prisma.transaction.deleteMany({ where: { id: { in: ids } } });
      await prisma.retailOrder.delete({ where: { id: 'mn-order' } });
    }
  }, 30_000);
});

describe('money on record stops a delete', () => {
  it('an account whose top-up was recorded but not credited cannot be hard-deleted', async () => {
    const wallet = await prisma.wallet.create({ data: { userId: BUYER } });
    await prisma.paymentCapture.create({
      data: {
        paymentAccount: 'razorpay', providerPaymentId: 'pay_mn_w', amountPaise: 100n, currency: 'USD',
        issue: 'WRONG_AMOUNT', issueAmountPaise: 100n, walletId: wallet.id,
      },
    });
    await expect(deleteUser(BUYER, ADMIN)).rejects.toMatchObject({ statusCode: 409 });

    // Deleting it yourself keeps the record and anonymises the account instead.
    await prisma.user.update({ where: { id: BUYER }, data: { password: await bcrypt.hash(PASSWORD, 4) } });
    await deleteAccount(BUYER, PASSWORD);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: BUYER } })).name).toBe('Deleted account');
    expect(await prisma.paymentCapture.count({ where: { walletId: wallet.id } })).toBe(1);
  });

  // A payment for the wrong amount marks nothing paid, so the capture is all
  // there is to say money arrived.
  it('demo data with a recorded payment is not purged', async () => {
    const farm = `${FARM}@test.local`;
    const tx = await deal({ paymentStatus: 'AWAITING_PAYMENT', deliveryStatus: 'PENDING' });
    await prisma.paymentCapture.create({
      data: {
        paymentAccount: 'razorpay', providerPaymentId: 'pay_mn_d', amountPaise: 100n, currency: 'INR',
        issue: 'WRONG_AMOUNT', issueAmountPaise: 100n, transactionId: tx.id,
      },
    });
    expect((await previewDemoData(ADMIN, [farm])).paid).toMatchObject({ captures: 1 });
    await expect(purgeDemoData(ADMIN, [farm])).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.transaction.count({ where: { id: tx.id } })).toBe(1);
  });

  it('demo data with a recorded seller payment is not purged, but "nothing owed" is not money', async () => {
    const farm = `${FARM}@test.local`;
    const paid = await released({ freightQuote: 800 });
    await recordSellerPayment(paid.id, ADMIN, { amount: 9_000, reference: 'UTR1' });
    await expect(purgeDemoData(ADMIN, [farm])).rejects.toMatchObject({ statusCode: 409 });

    await prisma.sellerPayment.update({ where: { transactionId: paid.id }, data: { amountPaise: 0n } });
    await purgeDemoData(ADMIN, [farm]);
    expect(await prisma.transaction.count({ where: { id: paid.id } })).toBe(0);
  });
});
