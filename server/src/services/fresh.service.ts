// =============================================================================
// Fresh Service: CropBid's own list, bought at the mandi and at the door by morning
// =============================================================================
// Decided 2026-12-24. Fresh used to be whatever farms near the shopper had put
// up for direct sale, so with no farms it was an empty screen. Now CropBid
// itself sells a preset list of vegetables, fruit and dairy: people order until
// midnight, CropBid buys what was ordered at the mandi before dawn, and
// delivers it that morning.
//
// HOW IT FITS. CropBid has a seller account of its own (utils/house.ts) and
// each priced item is an ordinary direct-sale listing on it, marked with
// `freshKey`. So the basket, the delivery fee, payment, cancelling and refunds
// are the ones every shop order already uses.
//
// THREE THINGS ONLY FRESH HAS
//   1. A preset list (utils/freshCatalogue.ts) and prices an admin types.
//      Nothing without a price is ever shown, and a price stays until changed.
//   2. A most-per-day for each item, not a stock count. It is put back at
//      midnight in India, because that night's orders are what gets bought.
//   3. Runs. A run is one morning's deliveries: every Fresh order PAID on the
//      day before it, by India's clock. Paid, not placed, because CropBid does
//      not go and buy vegetables for an order nobody has paid for.
// =============================================================================

import { Prisma } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { FRESH_CATEGORIES, FRESH_ITEMS, freshItem, withFresh } from '../utils/freshCatalogue';
import { HOUSE_NAME, HOUSE_PROFILE_ID, HOUSE_USER_ID } from '../utils/house';
import { istDay, istMidnight, shiftDay } from '../utils/istDay';
import { RETAIL_CITIES, RETAIL_PLACES, retailPlace } from '../utils/retailCities';
import { spotOf } from '../utils/deliverySpot';
import { STOCK_EPSILON } from './lotStock';
import { commodityFor } from './mandiCommodities';
import { notifyFreshOrderMoved } from './notification.helpers';
import { PUBLIC_SELLER_SELECT } from './publicSeller';
import { getAllRates } from './rates.service';

/** What an item's daily limit starts at until an admin sets one. */
export const DEFAULT_DAILY_KG = 50;

// Guards against a slipped decimal point, not a business rule.
export const FRESH_LIMITS = { maxPricePerKg: 10_000, maxDailyKg: 10_000 } as const;

const round = (n: number, places: number) => Number(n.toFixed(places));

// =============================================================================
// The midnight reset
// =============================================================================
// One conditional UPDATE: it touches only items still counting down for an
// earlier day, so running it twice, or from two processes in a deploy's
// overlap, does nothing the second time. Called wherever a stale count would
// matter (the shelf, an order, an item in a basket) and on the 15-minute tick;
// `rolledFor` makes every call after the day's first one free.
let rolledFor: string | null = null;

export async function rollFreshDay(now: Date = new Date()): Promise<void> {
  const today = istDay(now);
  if (rolledFor === today) return;
  await prisma.$executeRaw`
    UPDATE "Listing"
       SET "remainingQuantity" = "freshDailyKg",
           "freshDay" = ${today},
           "status" = 'ACTIVE'
     WHERE "freshKey" IS NOT NULL
       AND "freshDailyKg" IS NOT NULL
       AND ("freshDay" IS NULL OR "freshDay" < ${today})`;
  rolledFor = today;
}

/** Tests move the clock; a process never does. */
export function resetFreshDayMemo(): void {
  rolledFor = null;
}

// =============================================================================
// The shelf a household sees
// =============================================================================
export async function getFreshShelf(city: string) {
  const place = retailPlace(city);
  if (!place) return { city, sections: [] };
  await rollFreshDay();

  const listings = await prisma.listing.findMany({
    where: {
      farmerId: HOUSE_PROFILE_ID,
      freshKey: { not: null },
      status: 'ACTIVE',
      directSaleEnabled: true,
      retailPricePerUnit: { not: null },
      remainingQuantity: { gt: STOCK_EPSILON },
      location: { equals: place.city, mode: 'insensitive' },
    },
    include: { farmer: { select: PUBLIC_SELLER_SELECT } },
  });
  const byKey = new Map(listings.map((l) => [l.freshKey, l]));

  // In the list's own order, not the order they were priced in: people learn
  // where the onions are.
  const sections = FRESH_CATEGORIES.map((id) => ({
    id,
    listings: FRESH_ITEMS
      .filter((item) => item.category === id && byKey.has(item.key))
      .map((item) => withFresh(byKey.get(item.key)!)),
  })).filter((s) => s.listings.length > 0);

  return { city: place.city, sections };
}

// =============================================================================
// The list an admin prices
// =============================================================================
export interface MandiHint {
  perKg: number;
  mandis: number;
  /** The state the rate is from, or null for all India. */
  state: string | null;
  date: string;
}

// The day's mandi rate for each item: the city's own state where its mandis
// reported the crop, otherwise all India. Reference prices are left out,
// because a typical price shown beside the box as if it were today's would be
// priced against. No feed at all just means no hints; the prices still save.
async function mandiHints(state: string): Promise<Map<string, MandiHint>> {
  const hints = new Map<string, MandiHint>();
  try {
    const [here, india] = await Promise.all([getAllRates(state), getAllRates()]);
    for (const { rates } of [india, here]) {
      for (const r of rates) {
        if (r.source === 'reference' || r.mandis === 0) continue;
        const id = commodityFor(r.commodity)?.id;
        if (!id) continue;
        hints.set(id, {
          // The feed's litres are kilos here too (freshCatalogue).
          perKg: round(r.unit === 'QUINTAL' ? r.modal / 100 : r.modal, 1),
          mandis: r.mandis,
          state: r.state,
          date: r.date,
        });
      }
    }
  } catch (err) {
    console.error('[fresh] no mandi rates for the price list:', err instanceof Error ? err.message : err);
  }
  return hints;
}

function servedPlace(city?: string) {
  const place = city ? retailPlace(city) : RETAIL_PLACES[0];
  if (!place) throw new ApiError(400, `We don't deliver to homes in ${city}.`);
  return place;
}

export async function getFreshItems(city?: string) {
  const place = servedPlace(city);
  await rollFreshDay();
  const [listings, hints] = await Promise.all([
    prisma.listing.findMany({
      where: { farmerId: HOUSE_PROFILE_ID, freshKey: { not: null }, location: place.city },
    }),
    mandiHints(place.state),
  ]);
  const byKey = new Map(listings.map((l) => [l.freshKey, l]));

  return {
    city: place.city,
    cities: RETAIL_CITIES,
    items: FRESH_ITEMS.map((item) => {
      const l = byKey.get(item.key);
      const dailyKg = l?.freshDailyKg ?? DEFAULT_DAILY_KG;
      const left = l ? l.remainingQuantity : dailyKg;
      return {
        key: item.key,
        name: item.name,
        category: item.category,
        emoji: item.emoji,
        liquid: item.liquid,
        pricePerKg: l?.retailPricePerUnit ?? null,
        on: !!l && l.directSaleEnabled && l.retailPricePerUnit != null,
        dailyKg,
        orderedTodayKg: round(Math.max(0, dailyKg - left), 3),
        image: l?.images[0] ?? null,
        mandi: (item.feed && hints.get(commodityFor(item.feed)?.id ?? '')) || null,
      };
    }),
  };
}

export interface FreshItemChange {
  key: string;
  /** Rupees a kilo (a litre, for milk). Null takes the price off, and the item with it. */
  pricePerKg: number | null;
  on: boolean;
  dailyKg: number;
}

async function ensureHouse(tx: Prisma.TransactionClient, state: string) {
  await tx.user.upsert({
    where: { id: HOUSE_USER_ID },
    update: {},
    create: { id: HOUSE_USER_ID, name: HOUSE_NAME, role: 'FARMER' },
  });
  await tx.farmerProfile.upsert({
    where: { id: HOUSE_PROFILE_ID },
    update: {},
    create: {
      id: HOUSE_PROFILE_ID,
      userId: HOUSE_USER_ID,
      // The next-morning lane, which is what every client, older app builds
      // included, already works out for a wholesaler.
      sellerType: 'WHOLESALER',
      status: 'APPROVED',
      businessName: HOUSE_NAME,
      cropsGrown: [],
      state,
    },
  });
}

export async function saveFreshItems(changes: FreshItemChange[], city?: string) {
  const place = servedPlace(city);
  if (new Set(changes.map((c) => c.key)).size !== changes.length) {
    throw new ApiError(400, 'The same item is in this list twice.');
  }
  for (const c of changes) {
    const item = freshItem(c.key);
    if (!item) throw new ApiError(400, `"${c.key}" is not on the Fresh list.`);
    if (c.on && c.pricePerKg == null) throw new ApiError(400, `Type a price for ${item.name} before turning it on.`);
  }

  // Before the lock: yesterday's count must not be what today's limit is
  // worked out from.
  await rollFreshDay();
  const today = istDay();

  await prisma.$transaction(async (tx) => {
    // One save at a time, so two admins pricing the same new item cannot both
    // find no listing and both make one. $executeRaw because the function
    // returns void.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fresh-items'))`;
    await ensureHouse(tx, place.state);

    // An order takes its kilos off these same rows. Locked, so the count read
    // below is the one written back over, and in id order, the order a basket
    // claims them in, so the two cannot deadlock.
    await tx.$queryRaw`
      SELECT id FROM "Listing" WHERE "farmerId" = ${HOUSE_PROFILE_ID} AND "freshKey" IS NOT NULL
       ORDER BY id FOR UPDATE`;
    const existing = new Map(
      (await tx.listing.findMany({
        where: { farmerId: HOUSE_PROFILE_ID, location: place.city, freshKey: { in: changes.map((c) => c.key) } },
      })).map((l) => [l.freshKey!, l]),
    );

    // A photo already on the item in another city comes with it to this one.
    const photos = new Map(
      (await tx.listing.findMany({
        where: { farmerId: HOUSE_PROFILE_ID, freshKey: { in: changes.map((c) => c.key) }, images: { isEmpty: false } },
        select: { freshKey: true, images: true },
      })).map((l) => [l.freshKey!, l.images]),
    );

    for (const c of changes) {
      const item = freshItem(c.key)!;
      const listing = existing.get(c.key);
      // Nothing to keep for an item nobody has ever priced.
      if (!listing && c.pricePerKg == null) continue;

      // What was already ordered today still counts against a changed limit.
      // `left` goes BELOW ZERO when the limit is cut under it (8 kg ordered, a
      // limit of 5, so -3), because limit less left is the only record of what
      // was ordered. Kept at zero, raising the limit again sold those 3 kg a
      // second time, and a cancelled order gave back more than the limit.
      // Shoppers are told 0 (withFresh).
      const ordered = listing ? Math.max(0, (listing.freshDailyKg ?? 0) - listing.remainingQuantity) : 0;
      const left = round(c.dailyKg - ordered, 3);
      const stock = {
        quantity: c.dailyKg,
        freshDailyKg: c.dailyKg,
        freshDay: today,
        remainingQuantity: left,
        status: left > STOCK_EPSILON ? ('ACTIVE' as const) : ('SOLD' as const),
        directSaleEnabled: c.on,
        retailPricePerUnit: c.pricePerKg,
        // One fixed price, so both ends of the trade range are it. Any gap
        // between them is drawn as a discount by the app.
        ...(c.pricePerKg != null && { pricePerUnitMin: c.pricePerKg, pricePerUnitMax: c.pricePerKg }),
      };

      if (listing) {
        await tx.listing.update({ where: { id: listing.id }, data: { ...stock, cropName: item.name } });
      } else {
        await tx.listing.create({
          data: {
            ...stock,
            pricePerUnitMin: c.pricePerKg!,
            pricePerUnitMax: c.pricePerKg!,
            farmerId: HOUSE_PROFILE_ID,
            freshKey: c.key,
            cropName: item.name,
            unit: 'KG',
            qualityGrade: 'A',
            location: place.city,
            state: place.state,
            images: photos.get(c.key) ?? [],
          },
        });
      }
    }
  });

  return getFreshItems(place.city);
}

/**
 * Puts a photo on an item, in every city it is priced in: a tomato looks the
 * same in both. Returns the ones it replaced, for the caller to delete.
 */
export async function setFreshPhoto(key: string, image: string): Promise<string[]> {
  const item = freshItem(key);
  if (!item) throw new ApiError(404, 'That item is not on the Fresh list.');
  const where = { farmerId: HOUSE_PROFILE_ID, freshKey: key };
  const listings = await prisma.listing.findMany({ where, select: { images: true } });
  if (listings.length === 0) throw new ApiError(409, `Save a price for ${item.name} first, then add its photo.`);
  await prisma.listing.updateMany({ where, data: { images: [image] } });
  return [...new Set(listings.flatMap((l) => l.images))];
}

// =============================================================================
// A morning's run: what to buy, and who to take it to
// =============================================================================
const RUN_ORDER_SELECT = {
  id: true,
  itemsTotal: true,
  deliveryFee: true,
  totalAmount: true,
  paidAt: true,
  deliveryLat: true,
  deliveryLng: true,
  buyer: { select: { name: true, phone: true } },
  transactions: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      paymentStatus: true,
      deliveryStatus: true,
      listing: { select: { cropName: true, freshKey: true } },
      bid: { select: { quantity: true, deliveryAddress: true, contactPhone: true } },
    },
  },
} satisfies Prisma.RetailOrderSelect;

type RunOrder = Prisma.RetailOrderGetPayload<{ select: typeof RUN_ORDER_SELECT }>;

// A lot refunded on its own is not bought and not delivered.
const stillOn = (t: RunOrder['transactions'][number]) => t.paymentStatus === 'ESCROW' || t.paymentStatus === 'RELEASED';

export type RunStage = 'TO_PACK' | 'ON_THE_WAY' | 'DELIVERED';

function forRun(o: RunOrder) {
  const lots = o.transactions.filter(stillOn);
  const stage: RunStage = lots.some((t) => t.deliveryStatus === 'PENDING') ? 'TO_PACK'
    : lots.some((t) => t.deliveryStatus === 'IN_TRANSIT') ? 'ON_THE_WAY'
      : 'DELIVERED';
  const first = o.transactions[0];
  return {
    id: o.id,
    ref: o.id.slice(-6).toUpperCase(),
    transactionId: first?.id ?? null,
    deliverOn: shiftDay(istDay(o.paidAt!), 1),
    paidAt: o.paidAt,
    name: o.buyer.name,
    phone: first?.bid?.contactPhone || o.buyer.phone,
    address: first?.bid?.deliveryAddress ?? null,
    spot: spotOf(o.deliveryLat, o.deliveryLng),
    total: o.totalAmount,
    stage,
    items: lots.map((t) => ({
      name: t.listing.cropName,
      liquid: freshItem(t.listing.freshKey ?? '')?.liquid ?? false,
      kg: round(t.bid?.quantity ?? 0, 3),
    })),
  };
}

const FRESH_PAID = { sellerId: HOUSE_USER_ID, cancelledAt: null } as const;

// Orders paid in the same instant keep one order between two looks at the list.
const BY_PAID = [{ paidAt: 'asc' as const }, { createdAt: 'asc' as const }, { id: 'asc' as const }];

export async function getFreshRun(day?: string, city?: string) {
  // One city, one round: nobody packs a Wardha bag into a Nagpur van. Every lot
  // of an order is in the shopper's city, so any one of them says which.
  const place = servedPlace(city);
  const mine = { ...FRESH_PAID, transactions: { some: { listing: { location: place.city } } } };
  const deliverOn = day ?? shiftDay(istDay(), 1);
  const from = istMidnight(shiftDay(deliverOn, -1));
  const to = istMidnight(deliverOn);

  const [inRun, before, notPaid] = await Promise.all([
    prisma.retailOrder.findMany({
      where: { ...mine, paidAt: { gte: from, lt: to } },
      orderBy: BY_PAID,
      select: RUN_ORDER_SELECT,
    }),
    // Orders from an earlier run that never got there. Without this they would
    // sit on a day nobody opens again.
    prisma.retailOrder.findMany({
      where: {
        ...mine,
        paidAt: { lt: from },
        AND: { transactions: { some: { paymentStatus: 'ESCROW', deliveryStatus: { in: ['PENDING', 'IN_TRANSIT'] } } } },
      },
      orderBy: BY_PAID,
      select: RUN_ORDER_SELECT,
    }),
    prisma.retailOrder.count({
      where: { ...mine, paidAt: null, createdAt: { gte: from, lt: to } },
    }),
  ]);

  // Every lot refunded one by one leaves an order with nothing in it.
  const orders = inRun.map(forRun).filter((o) => o.items.length > 0);

  const kgByKey = new Map<string, number>();
  for (const o of inRun) {
    for (const t of o.transactions.filter(stillOn)) {
      const key = t.listing.freshKey ?? '';
      kgByKey.set(key, (kgByKey.get(key) ?? 0) + (t.bid?.quantity ?? 0));
    }
  }

  return {
    city: place.city,
    cities: RETAIL_CITIES,
    deliverOn,
    /** False while people can still order into this run, so the list is not final. */
    closed: Date.now() >= to.getTime(),
    buy: FRESH_ITEMS
      .filter((i) => (kgByKey.get(i.key) ?? 0) > STOCK_EPSILON)
      .map((i) => ({ key: i.key, name: i.name, category: i.category, liquid: i.liquid, kg: round(kgByKey.get(i.key)!, 3) })),
    orders,
    late: before.map(forRun),
    notPaid,
  };
}

// =============================================================================
// On the way, delivered
// =============================================================================
// Whole orders, because an order is one bag. A shop moves its own lots through
// updateDeliveryStatus; here CropBid is the seller, and an admin does it.
//
// The order row is locked first, which is also the first row a cancellation
// writes. So the two take turns: whoever is second sees what the first did and
// is refused, rather than both working through the same items at once.
// Each order is its own transaction: one that was cancelled a minute ago must
// not stop the other nineteen from being marked.
export async function moveFreshOrders(ids: string[], to: 'IN_TRANSIT' | 'DELIVERED') {
  const moved: string[] = [];
  const refused: { ref: string; reason: string }[] = [];

  for (const id of [...new Set(ids)]) {
    const ref = id.slice(-6).toUpperCase();
    try {
      const told = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "RetailOrder" WHERE id = ${id} FOR UPDATE`;
        const order = await tx.retailOrder.findUnique({
          where: { id },
          select: {
            sellerId: true, buyerId: true, cancelledAt: true, paidAt: true,
            transactions: { select: { id: true }, take: 1, orderBy: { createdAt: 'asc' } },
          },
        });
        if (!order || order.sellerId !== HOUSE_USER_ID) throw new ApiError(404, 'Not a Fresh order');
        if (order.cancelledAt) throw new ApiError(409, 'Cancelled');
        if (!order.paidAt) throw new ApiError(409, 'Not paid for yet');
        const { count } = await tx.transaction.updateMany({
          where: {
            retailOrderId: id,
            paymentStatus: 'ESCROW',
            // Straight to delivered is allowed: whoever is doing the round may
            // only get to press a button at the end of it.
            deliveryStatus: { in: to === 'IN_TRANSIT' ? ['PENDING'] : ['PENDING', 'IN_TRANSIT'] },
          },
          data: { deliveryStatus: to },
        });
        if (count === 0) throw new ApiError(409, to === 'IN_TRANSIT' ? 'Already sent' : 'Already delivered');
        return { buyerId: order.buyerId, items: count, transactionId: order.transactions[0].id };
      });
      moved.push(id);
      void notifyFreshOrderMoved(told.buyerId, to, told.items, id, told.transactionId).catch(() => {});
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      refused.push({ ref, reason: err.message });
    }
  }
  return { moved, refused };
}
