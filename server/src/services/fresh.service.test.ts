// =============================================================================
// CropBid's own Fresh list, against a real Postgres
// =============================================================================
// What has to hold (fresh.service.ts):
//   - nothing without a price is ever on the shelf
//   - an item is back to its daily limit after midnight in India, once
//   - a price change does not undo what was already ordered today
//   - Fresh items never reach the trade market
//   - CropBid charges itself no 2%, and has no truck to book
//   - the morning's list is what was PAID for yesterday, and nothing else
//   - an order cannot be cancelled and sent out at the same moment
// =============================================================================

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./rates.service', () => ({
  getAllRates: vi.fn(async (state?: string) => ({
    rates: state
      ? [{ commodity: 'Tomato', unit: 'KG', modal: 14, mandis: 9, source: 'mandi', state, date: '2026-12-24' }]
      : [
        { commodity: 'Tomato', unit: 'KG', modal: 18, mandis: 200, source: 'mandi', state: null, date: '2026-12-24' },
        { commodity: 'Onion', unit: 'QUINTAL', modal: 2250, mandis: 150, source: 'mandi', state: null, date: '2026-12-24' },
        { commodity: 'Potato', unit: 'KG', modal: 11, mandis: 0, source: 'reference', state: null, date: '2026-12-24' },
      ],
  })),
}));
vi.mock('./push.service', () => ({ pushToUser: vi.fn(() => Promise.resolve()) }));
vi.mock('./email.service', () => ({ sendNewOrderEmail: vi.fn(() => Promise.resolve()), sendFreshOrderEmail: vi.fn(() => Promise.resolve()) }));

import { prisma } from '../lib/prisma';
import { HOUSE_PROFILE_ID, HOUSE_USER_ID } from '../utils/house';
import { istDay, istMidnight, shiftDay } from '../utils/istDay';
import { countAttentionItems, deleteUser, getAllListings, getUsers } from './admin.service';
import { browseListings, getRetailCities, listRetailShops } from './browse.service';
import { placeBid } from './bid.service';
import { sendFreshOrderEmail } from './email.service';
import {
  getFreshItems, getFreshRun, getFreshShelf, moveFreshOrders, resetFreshDayMemo, rollFreshDay, saveFreshItems, setFreshPhoto,
} from './fresh.service';
import { getListingById } from './listing.service';
import { alertFreshOrders } from './orderAlert.service';
import { cancelRetailOrder, createRetailOrder } from './retailOrder.service';
import { getMyTransactions, getTransaction } from './transaction.service';

const SHOPPER = 'fr-shopper';
const ADMIN = 'fr-admin';
const TODAY = istDay();
const TOMORROW = shiftDay(TODAY, 1);

async function clean() {
  await prisma.transaction.deleteMany({ where: { farmerId: HOUSE_USER_ID } });
  await prisma.retailOrder.deleteMany({ where: { sellerId: HOUSE_USER_ID } });
  await prisma.bid.deleteMany({ where: { listing: { farmerId: HOUSE_PROFILE_ID } } });
  await prisma.user.deleteMany({ where: { id: { in: [HOUSE_USER_ID, SHOPPER, `${SHOPPER}-w`, ADMIN] } } });
  resetFreshDayMemo();
}

beforeEach(async () => {
  vi.clearAllMocks();
  await clean();
  await prisma.user.create({ data: { id: SHOPPER, name: 'Asha', role: 'CONSUMER', phone: '9800000901', location: 'Nagpur' } });
  await prisma.user.create({ data: { id: ADMIN, name: 'Ops', role: 'ADMIN', email: 'fr-admin@test.local' } });
});
afterAll(clean);

const price = (key: string, pricePerKg: number | null, over: Partial<{ on: boolean; dailyKg: number }> = {}) =>
  ({ key, pricePerKg, on: pricePerKg != null, dailyKg: 50, ...over });
const item = (key: string) => prisma.listing.findFirstOrThrow({ where: { farmerId: HOUSE_PROFILE_ID, freshKey: key } });

let n = 0;
async function order(lines: [string, number][], spot?: { lat: number; lng: number }) {
  const rows = await Promise.all(lines.map(async ([key, quantity]) => ({
    listingId: (await item(key)).id, quantity, unit: 'KG' as const, idempotencyKey: `fr-${Date.now()}-${n++}`,
  })));
  const { order: o } = await createRetailOrder(SHOPPER, {
    lines: rows, deliveryAddress: 'Ramdaspeth, Nagpur 440010', contactPhone: '9800000901', handlingFee: 10, spot,
  });
  return o;
}
async function pay(id: string, at: Date = new Date()) {
  await prisma.retailOrder.update({ where: { id }, data: { paidAt: at } });
  await prisma.transaction.updateMany({ where: { retailOrderId: id }, data: { paymentStatus: 'ESCROW' } });
}

describe('the shelf', () => {
  it('is empty until something is priced, and then shows only what is', async () => {
    expect((await getFreshShelf('Nagpur')).sections).toEqual([]);
    await saveFreshItems([price('onion', 32), price('tomato', 28), price('paneer', 380), price('potato', null)]);

    const shelf = await getFreshShelf('nagpur ');
    // In the list's order, not the order they were typed.
    expect(shelf.sections.map((s) => [s.id, s.listings.map((l) => l.freshKey)]))
      .toEqual([['veg', ['tomato', 'onion']], ['dairy', ['paneer']]]);
    const [tomato] = shelf.sections[0].listings;
    expect(tomato).toMatchObject({
      cropName: 'Tomato', unit: 'KG', retailPricePerUnit: 28, pricePerUnitMin: 28, pricePerUnitMax: 28, remainingQuantity: 50,
      fresh: { category: 'veg', hi: 'टमाटर', packsKg: [0.5, 1, 2] },
    });
    expect(tomato.farmer.user.name).toBe('CropBid Fresh');
  });

  it('has nothing for a city we do not deliver to', async () => {
    await saveFreshItems([price('tomato', 28)]);
    expect((await getFreshShelf('Pune')).sections).toEqual([]);
  });

  it('hides an item turned off and keeps its price for next time', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await saveFreshItems([price('tomato', 28, { on: false })]);
    expect((await getFreshShelf('Nagpur')).sections).toEqual([]);
    const { items } = await getFreshItems();
    expect(items.find((i) => i.key === 'tomato')).toMatchObject({ pricePerKg: 28, on: false });
  });

  it('always offers every city we serve, whatever is on sale, with the area each covers', async () => {
    const cities = await getRetailCities();
    expect(cities.map((c) => c.city)).toEqual(['Nagpur', 'Wardha']);
    for (const c of cities) expect(c).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number), radiusKm: expect.any(Number), pins: expect.any(Array) });
  });
});

describe('pricing', () => {
  it('refuses an item turned on without a price, one not on the list, and a repeat', async () => {
    await expect(saveFreshItems([price('tomato', null, { on: true })])).rejects.toMatchObject({ statusCode: 400 });
    await expect(saveFreshItems([price('dragonfruit', 90)])).rejects.toMatchObject({ statusCode: 400 });
    await expect(saveFreshItems([price('tomato', 28), price('tomato', 30)])).rejects.toMatchObject({ statusCode: 400 });
    await expect(saveFreshItems([price('tomato', 28)], 'Pune')).rejects.toMatchObject({ statusCode: 400 });
  });

  it("shows the state's mandi rate where it has one, India's otherwise, and never a reference price", async () => {
    const { items } = await getFreshItems();
    const hint = (key: string) => items.find((i) => i.key === key)!.mandi;
    expect(hint('tomato')).toMatchObject({ perKg: 14, state: 'Maharashtra', mandis: 9 });
    expect(hint('onion')).toMatchObject({ perKg: 22.5, state: null });
    expect(hint('potato')).toBeNull();
    expect(hint('curry-leaves')).toBeNull();
  });

  it('keeps what was ordered today when the daily limit changes', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await order([['tomato', 8]]);
    await saveFreshItems([price('tomato', 30, { dailyKg: 20 })]);
    expect(await item('tomato')).toMatchObject({ remainingQuantity: 12, freshDailyKg: 20, retailPricePerUnit: 30, status: 'ACTIVE' });
    // Cut below what is already sold: nothing left, and off the shelf.
    await saveFreshItems([price('tomato', 30, { dailyKg: 5 })]);
    expect(await item('tomato')).toMatchObject({ status: 'SOLD' });
    expect((await getFreshShelf('Nagpur')).sections).toEqual([]);
    // A basket re-reading it is told none are left, never less than none.
    expect((await getListingById((await item('tomato')).id)).remainingQuantity).toBe(0);
  });

  it('still knows what was ordered after the limit went below it', async () => {
    await saveFreshItems([price('tomato', 28)]);
    const five = await order([['tomato', 5]]);
    const three = await order([['tomato', 3]]);
    const today = async () => (await getFreshItems()).items.find((i) => i.key === 'tomato')!.orderedTodayKg;

    await saveFreshItems([price('tomato', 28, { dailyKg: 5 })]);
    expect(await today()).toBe(8);
    // Raised again: 8 of the 10 are gone, so 2 are left and not 5.
    await saveFreshItems([price('tomato', 28, { dailyKg: 10 })]);
    expect(await item('tomato')).toMatchObject({ remainingQuantity: 2, status: 'ACTIVE' });

    // Cut again, then cancelled: only what brings it back under the limit is
    // for sale.
    await saveFreshItems([price('tomato', 28, { dailyKg: 5 })]);
    await cancelRetailOrder(three.id, { userId: SHOPPER, role: 'CONSUMER' });
    expect(await item('tomato')).toMatchObject({ remainingQuantity: 0, status: 'SOLD' });
    await cancelRetailOrder(five.id, { userId: SHOPPER, role: 'CONSUMER' });
    expect(await item('tomato')).toMatchObject({ remainingQuantity: 5, status: 'ACTIVE' });
    expect(await today()).toBe(0);
  });

  it('makes one listing when two admins price the same new item at once', async () => {
    for (let round = 0; round < 5; round++) {
      await prisma.listing.deleteMany({ where: { farmerId: HOUSE_PROFILE_ID } });
      await Promise.all([saveFreshItems([price('tomato', 28)]), saveFreshItems([price('tomato', 30)])]);
      expect(await prisma.listing.count({ where: { farmerId: HOUSE_PROFILE_ID, freshKey: 'tomato' } })).toBe(1);
    }
  });

  it('takes a photo only once the item has a price, and hands back the old one', async () => {
    await expect(setFreshPhoto('tomato', '/uploads/listings/a.webp')).rejects.toMatchObject({ statusCode: 409 });
    await saveFreshItems([price('tomato', 28)]);
    expect(await setFreshPhoto('tomato', '/uploads/listings/a.webp')).toEqual([]);
    expect(await setFreshPhoto('tomato', '/uploads/listings/b.webp')).toEqual(['/uploads/listings/a.webp']);
    await saveFreshItems([price('tomato', 29)]);
    expect((await item('tomato')).images).toEqual(['/uploads/listings/b.webp']);
  });
});

describe('the midnight reset', () => {
  const yesterday = { freshDay: shiftDay(TODAY, -1) };

  it('puts a sold-out item back on sale at its daily limit', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await order([['tomato', 50]]);
    expect(await item('tomato')).toMatchObject({ status: 'SOLD' });

    await prisma.listing.updateMany({ where: { freshKey: 'tomato' }, data: yesterday });
    resetFreshDayMemo();
    await rollFreshDay();
    expect(await item('tomato')).toMatchObject({ status: 'ACTIVE', remainingQuantity: 50, freshDay: TODAY });
  });

  it('runs once a day, so it never gives back what was ordered since', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await order([['tomato', 8]]);
    resetFreshDayMemo(); // another process, or a restart
    await rollFreshDay();
    expect((await item('tomato')).remainingQuantity).toBe(42);
  });

  it('is applied when a basket re-reads one item', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await prisma.listing.updateMany({ where: { freshKey: 'tomato' }, data: { ...yesterday, status: 'SOLD', remainingQuantity: 0 } });
    resetFreshDayMemo();
    const l = await getListingById((await item('tomato')).id);
    expect(l).toMatchObject({ status: 'ACTIVE', remainingQuantity: 50, fresh: { key: 'tomato' } });
  });

  it('leaves an ordinary lot alone', async () => {
    await saveFreshItems([price('tomato', 28)]);
    const lot = await prisma.listing.create({
      data: {
        farmerId: HOUSE_PROFILE_ID, cropName: 'Wheat', quantity: 10, remainingQuantity: 3, qualityGrade: 'A',
        pricePerUnitMin: 1, pricePerUnitMax: 1, location: 'Nagpur', state: 'Maharashtra', status: 'SOLD',
      },
    });
    resetFreshDayMemo();
    await rollFreshDay();
    expect(await prisma.listing.findUniqueOrThrow({ where: { id: lot.id } })).toMatchObject({ remainingQuantity: 3, status: 'SOLD' });
  });
});

describe('ordering', () => {
  beforeEach(() => saveFreshItems([price('tomato', 28), price('onion', 32), price('coriander', 120, { dailyKg: 1 })]));

  it('is one shop order with the usual fees and no 2%', async () => {
    const o = await order([['tomato', 2], ['onion', 1]]);
    expect(o).toMatchObject({ sellerId: HOUSE_USER_ID, itemsTotal: 88, deliveryFee: 30, handlingFee: 10, totalAmount: 128 });
    const lots = await prisma.transaction.findMany({ where: { retailOrderId: o.id } });
    expect(lots.map((t) => [t.platformFeePercent, t.platformFeeAmount])).toEqual([[0, 0], [0, 0]]);
  });

  it('sells the last 100 g of a kilo sold 100 g at a time', async () => {
    for (let i = 0; i < 10; i++) await order([['coriander', 0.1]]);
    expect(await item('coriander')).toMatchObject({ status: 'SOLD' });
    await expect(order([['coriander', 0.1]])).rejects.toMatchObject({ statusCode: 409 });
  });

  it('gives the kilos back when cancelled the same day, and not a day later', async () => {
    const same = await order([['tomato', 5]]);
    await cancelRetailOrder(same.id, { userId: SHOPPER, role: 'CONSUMER' });
    expect((await item('tomato')).remainingQuantity).toBe(50);

    const old = await order([['tomato', 5]]);
    await prisma.retailOrder.update({ where: { id: old.id }, data: { createdAt: istMidnight(shiftDay(TODAY, -1)) } });
    await cancelRetailOrder(old.id, { userId: SHOPPER, role: 'CONSUMER' });
    expect((await item('tomato')).remainingQuantity).toBe(45);
  });

  it('writes nothing to a bell nobody reads, and tells admins once, when it is paid', async () => {
    const o = await order([['tomato', 2], ['onion', 1]]);
    await alertFreshOrders([o.id]);
    expect(sendFreshOrderEmail).not.toHaveBeenCalled();

    await pay(o.id);
    await alertFreshOrders([o.id]);
    expect(sendFreshOrderEmail).toHaveBeenCalledTimes(1);
    expect(sendFreshOrderEmail).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      deliverOn: TOMORROW, items: expect.stringContaining('Tomato 2 kg'), deliveryAddress: 'Ramdaspeth, Nagpur 440010', totalAmount: 128,
    }));
    await vi.waitFor(async () => {
      expect(await prisma.notification.count({ where: { userId: ADMIN, type: 'FRESH_ORDER' } })).toBe(1);
    });
    expect(await prisma.notification.count({ where: { userId: HOUSE_USER_ID } })).toBe(0);
  });
});

describe('kept out of everything that is not Fresh', () => {
  beforeEach(() => saveFreshItems([price('tomato', 28)]));

  it('is on no trade list, and is there for app builds that only know direct sale', async () => {
    const has = (r: { listings: { freshKey: string | null }[] }) => r.listings.some((l) => l.freshKey);
    expect(has(await browseListings({ crop: 'Tomato' }) as never)).toBe(false);
    expect(has(await browseListings({ directSale: true, location: 'Nagpur' }) as never)).toBe(true);
    expect(has(await browseListings({ directSale: true, location: 'Nagpur', excludeFresh: true }) as never)).toBe(false);
    expect(has(await getAllListings(undefined, 200) as never)).toBe(false);
    expect((await listRetailShops({ city: 'Nagpur' })).some((s) => s.id === HOUSE_PROFILE_ID)).toBe(false);
  });

  it('takes no bids', async () => {
    await prisma.user.create({
      data: { id: 'fr-buyer', name: 'B', role: 'BUYER', buyerProfile: { create: { companyName: 'B', companyType: 'PROCESSOR', status: 'APPROVED' } } },
    });
    try {
      await expect(placeBid('fr-buyer', { listingId: (await item('tomato')).id, bidPricePerUnit: 28, quantity: 1 } as never))
        .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('fixed price') });
    } finally {
      await prisma.user.delete({ where: { id: 'fr-buyer' } });
    }
  });

  it('is not a user, cannot be deleted as one, and has no truck to book', async () => {
    expect((await getUsers('CropBid Fresh')).total).toBe(0);
    await expect(deleteUser(HOUSE_USER_ID, ADMIN)).rejects.toMatchObject({ statusCode: 403 });
    const before = await countAttentionItems();
    await pay((await order([['tomato', 1]])).id);
    expect(await countAttentionItems()).toBe(before);
  });
});

describe("the morning's run", () => {
  beforeEach(() => saveFreshItems([price('tomato', 28), price('onion', 32)]));

  it('buys what was paid for the day before, added up, and says who gets it', async () => {
    const a = await order([['tomato', 2], ['onion', 1]]);
    const b = await order([['tomato', 1.5]]);
    const unpaid = await order([['tomato', 9]]);
    await pay(a.id);
    await pay(b.id);

    const run = await getFreshRun();
    expect(run).toMatchObject({ deliverOn: TOMORROW, closed: false, notPaid: 1, late: [] });
    expect(run.buy).toEqual([
      { key: 'tomato', name: 'Tomato', category: 'veg', liquid: false, kg: 3.5 },
      { key: 'onion', name: 'Onion', category: 'veg', liquid: false, kg: 1 },
    ]);
    expect(run.orders.map((o) => o.id)).toEqual([a.id, b.id]);
    expect(run.orders.map((o) => o.id)).not.toContain(unpaid.id);
    expect(run.orders[0]).toMatchObject({
      name: 'Asha', phone: '9800000901', address: 'Ramdaspeth, Nagpur 440010', stage: 'TO_PACK', total: 128,
    });
  });

  it('puts an order in the run by when it was paid, by the minute, in India', async () => {
    const a = await order([['tomato', 1]]);
    const midnight = istMidnight(TODAY);
    await pay(a.id, new Date(midnight.getTime() - 1000));
    expect((await getFreshRun(TODAY)).orders).toHaveLength(1);
    expect((await getFreshRun(TODAY)).closed).toBe(true);
    await pay(a.id, midnight);
    expect((await getFreshRun(TODAY)).orders).toHaveLength(0);
    expect((await getFreshRun(TOMORROW)).orders).toHaveLength(1);
  });

  it('leaves out a cancelled order and an item refunded on its own', async () => {
    const off = await order([['tomato', 4]]);
    await pay(off.id);
    await cancelRetailOrder(off.id, { userId: SHOPPER, role: 'CONSUMER' });
    const part = await order([['tomato', 2], ['onion', 1]]);
    await pay(part.id);
    await prisma.transaction.updateMany({
      where: { retailOrderId: part.id, listing: { freshKey: 'onion' } }, data: { paymentStatus: 'REFUNDED' },
    });
    const run = await getFreshRun();
    expect(run.buy).toEqual([expect.objectContaining({ key: 'tomato', kg: 2 })]);
    expect(run.orders.map((o) => o.items)).toEqual([[{ name: 'Tomato', kg: 2, liquid: false }]]);
  });

  it('is one round per city, with its own prices, limits and one photo for both', async () => {
    await saveFreshItems([price('tomato', 28)]);
    await setFreshPhoto('tomato', '/uploads/listings/t.webp');
    await saveFreshItems([price('tomato', 31, { dailyKg: 20 })], 'wardha');
    const inWardha = await prisma.listing.findFirstOrThrow({ where: { freshKey: 'tomato', location: 'Wardha' } });
    expect(inWardha).toMatchObject({ retailPricePerUnit: 31, remainingQuantity: 20, images: ['/uploads/listings/t.webp'] });
    expect((await getFreshShelf('Wardha')).sections[0].listings).toHaveLength(1);

    const there = await prisma.user.create({ data: { id: `${SHOPPER}-w`, name: 'Ravi', role: 'CONSUMER', phone: '9800000902', location: 'Wardha' } });
    const line = { listingId: inWardha.id, quantity: 2, unit: 'KG' as const };
    const place = (idempotencyKey: string, deliveryAddress: string) =>
      createRetailOrder(there.id, { lines: [{ ...line, idempotencyKey }], deliveryAddress, contactPhone: '9800000902', handlingFee: 10 });
    await expect(place('fr-w1', 'Ramdaspeth, Nagpur 440010')).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('is in Nagpur') });
    const { order: o } = await place('fr-w2', 'Pipri Meghe, Wardha 442001');
    await pay(o.id);

    expect((await getFreshRun(TOMORROW, 'Wardha')).orders.map((r) => r.name)).toEqual(['Ravi']);
    expect(await getFreshRun(TOMORROW, 'Nagpur')).toMatchObject({ orders: [], buy: [], city: 'Nagpur' });
  });

  it('carries the exact spot of the door to whoever delivers, and to nobody else', async () => {
    const door = { lat: 21.130712, lng: 79.066934 };
    const a = await order([['tomato', 2]], door);
    await pay(a.id);
    const b = await order([['tomato', 1]]);
    await pay(b.id);
    expect((await getFreshRun()).orders.map((o) => o.spot)).toEqual([door, null]);

    const lot = a.transactions[0].id;
    expect(await getTransaction(lot, ADMIN, 'ADMIN')).toMatchObject({ deliverySpot: door });

    // The seller's side of every answer that could hold the order.
    const seen = JSON.stringify([
      a,
      await getTransaction(lot, HOUSE_USER_ID, 'FARMER'),
      await getMyTransactions(HOUSE_USER_ID, 'FARMER'),
      await cancelRetailOrder(a.id, { userId: HOUSE_USER_ID, role: 'FARMER' }, 'Shop closed today'),
    ]);
    expect(seen).toContain(a.id);
    expect(seen).not.toMatch(/21\.1307|79\.0669|deliveryLat|deliverySpot/);
  });

  it('refuses a spot in another city, before any stock is taken', async () => {
    await expect(order([['tomato', 2]], { lat: 20.7417, lng: 78.6056 }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('not in Nagpur') });
    expect((await item('tomato')).remainingQuantity).toBe(50);
  });

  it('keeps an undelivered order in sight on later days', async () => {
    const a = await order([['tomato', 1]]);
    await pay(a.id, new Date(istMidnight(TODAY).getTime() - 36 * 3_600_000));
    expect((await getFreshRun(TODAY)).late.map((o) => o.id)).toEqual([a.id]);
    await moveFreshOrders([a.id], 'DELIVERED');
    expect((await getFreshRun(TODAY)).late).toEqual([]);
  });
});

describe('on the way and delivered', () => {
  beforeEach(() => saveFreshItems([price('tomato', 28), price('onion', 32)]));
  const stages = async (id: string) =>
    (await prisma.transaction.findMany({ where: { retailOrderId: id }, select: { deliveryStatus: true } })).map((t) => t.deliveryStatus);

  it('moves every item of the order and tells the shopper once', async () => {
    const a = await order([['tomato', 2], ['onion', 1]]);
    await pay(a.id);
    expect(await moveFreshOrders([a.id], 'IN_TRANSIT')).toEqual({ moved: [a.id], refused: [] });
    expect(await stages(a.id)).toEqual(['IN_TRANSIT', 'IN_TRANSIT']);
    await vi.waitFor(async () => {
      expect(await prisma.notification.count({ where: { userId: SHOPPER, type: 'DELIVERY_UPDATE' } })).toBe(1);
    });
    expect((await moveFreshOrders([a.id], 'IN_TRANSIT')).refused).toEqual([{ ref: a.id.slice(-6).toUpperCase(), reason: 'Already sent' }]);
    expect((await moveFreshOrders([a.id], 'DELIVERED')).moved).toEqual([a.id]);
    expect(await stages(a.id)).toEqual(['DELIVERED', 'DELIVERED']);
  });

  it('refuses an unpaid or cancelled one and still moves the rest', async () => {
    const [good, unpaid, off] = [await order([['tomato', 1]]), await order([['tomato', 1]]), await order([['tomato', 1]])];
    await pay(good.id);
    await pay(off.id);
    await cancelRetailOrder(off.id, { userId: SHOPPER, role: 'CONSUMER' });
    const r = await moveFreshOrders([unpaid.id, off.id, good.id], 'IN_TRANSIT');
    expect(r.moved).toEqual([good.id]);
    expect(r.refused.map((x) => x.reason)).toEqual(['Not paid for yet', 'Cancelled']);
  });

  it('never both cancels and sends the same order', async () => {
    for (let round = 0; round < 10; round++) {
      const a = await order([['tomato', 1], ['onion', 1]]);
      await pay(a.id);
      const [moved, cancelled] = await Promise.all([
        moveFreshOrders([a.id], 'IN_TRANSIT').then((r) => r.moved.length === 1),
        cancelRetailOrder(a.id, { userId: SHOPPER, role: 'CONSUMER' }).then(() => true, () => false),
      ]);
      expect(moved !== cancelled, `round ${round}: moved ${moved}, cancelled ${cancelled}`).toBe(true);
      expect(new Set(await stages(a.id))).toEqual(new Set([moved ? 'IN_TRANSIT' : 'CANCELLED']));
    }
  });
});
