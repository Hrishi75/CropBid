// =============================================================================
// Offers: a message from CropBid to the phones of people who asked for them
// =============================================================================
// Written by an admin at /admin/offers. It goes ONLY to accounts that turned
// "Offers and new shops" on, and it lands in their bell as well, so tapping
// the notification opens something that says the same thing.
//
// TWO A WEEK, held here rather than on the page. Somebody who gets too many
// blocks CropBid at the phone, and then misses "your order is on the way" as
// well. It is counted per group, and a message to everyone counts against all
// of them, so nobody can be sent three by splitting it up.
// =============================================================================

import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { RETAIL_CITIES } from '../utils/retailCities';
import { recordAudit } from './audit.service';
import { sendPushes } from './push.service';
import type { OfferAudience, Prisma } from '../generated/prisma/client';

export const MAX_PER_WEEK = 2;
const WEEK_MS = 7 * 24 * 60 * 60_000;

const GROUPS = ['SHOPPERS', 'FARMS', 'SHOPS', 'WHOLESALERS', 'BUYERS'] as const;

const IS: Record<OfferAudience, Prisma.UserWhereInput> = {
  EVERYONE: {},
  SHOPPERS: { role: 'CONSUMER' },
  FARMS: { role: 'FARMER', farmerProfile: { is: { sellerType: 'FARMER' } } },
  SHOPS: { role: 'FARMER', farmerProfile: { is: { sellerType: 'LOCAL_SHOP' } } },
  WHOLESALERS: { role: 'FARMER', farmerProfile: { is: { sellerType: 'WHOLESALER' } } },
  BUYERS: { role: 'BUYER' },
};

/** A city narrows shoppers only, and only to one we deliver in. */
function checkedCity(audience: OfferAudience, city?: string | null): string | null {
  if (!city) return null;
  const served = RETAIL_CITIES.find((c) => c.toLowerCase() === city.trim().toLowerCase());
  if (audience !== 'SHOPPERS' || !served) throw new ApiError(400, 'Choose a city we deliver in, for shoppers only');
  return served;
}

// They said yes, they have a phone to send it to, and they are not suspended.
const reachable = (audience: OfferAudience, city: string | null): Prisma.UserWhereInput => ({
  ...IS[audience],
  ...(city && { location: { equals: city, mode: 'insensitive' } }),
  pushOffers: true,
  pushToken: { not: null },
  suspended: false,
});

/** What the page needs: how many phones each group reaches, and what was sent. */
export async function getOffersPage() {
  const [sent, ...counts] = await Promise.all([
    prisma.offerBroadcast.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, title: true, message: true, audience: true, city: true, recipients: true, createdAt: true },
    }),
    ...(Object.keys(IS) as OfferAudience[]).map(async (a) => [a, await prisma.user.count({ where: reachable(a, null) })] as const),
    ...RETAIL_CITIES.map(async (c) => [`SHOPPERS:${c}`, await prisma.user.count({ where: reachable('SHOPPERS', c) })] as const),
  ]);
  return { sent, reach: Object.fromEntries(counts), cities: RETAIL_CITIES, maxPerWeek: MAX_PER_WEEK };
}

export async function sendOffer(
  adminId: string,
  input: { title: string; message: string; audience: OfferAudience; city?: string | null },
) {
  const city = checkedCity(input.audience, input.city);

  const { broadcast, people } = await prisma.$transaction(async (tx) => {
    // One at a time, so two admins pressing Send together are both counted.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('offer-broadcast'))`;

    const recent = await tx.offerBroadcast.findMany({
      where: { createdAt: { gt: new Date(Date.now() - WEEK_MS) } },
      orderBy: { createdAt: 'asc' },
      select: { title: true, message: true, audience: true, city: true, createdAt: true },
    });
    // A double click, or a page left open and pressed again.
    if (recent.some((r) => r.title === input.title && r.message === input.message && r.audience === input.audience && r.city === city)) {
      throw new ApiError(409, 'You already sent this message to these people this week', 'OFFER_ALREADY_SENT');
    }
    for (const group of input.audience === 'EVERYONE' ? GROUPS : [input.audience]) {
      const theirs = recent.filter((r) => r.audience === group || r.audience === 'EVERYONE');
      if (theirs.length >= MAX_PER_WEEK) {
        const free = new Date(theirs[theirs.length - MAX_PER_WEEK].createdAt.getTime() + WEEK_MS);
        const when = free.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
        throw new ApiError(409, `These people already got ${MAX_PER_WEEK} offers this week. You can send the next one after ${when}.`, 'OFFER_LIMIT');
      }
    }

    const people = await tx.user.findMany({
      where: reachable(input.audience, city),
      select: { id: true, pushToken: true },
    });
    if (people.length === 0) {
      throw new ApiError(409, 'Nobody in this group has turned offers on in the app yet', 'OFFER_NOBODY');
    }

    const broadcast = await tx.offerBroadcast.create({
      data: { title: input.title, message: input.message, audience: input.audience, city, recipients: people.length, sentById: adminId },
      select: { id: true, title: true, message: true, audience: true, city: true, recipients: true, createdAt: true },
    });
    await tx.notification.createMany({
      data: people.map((p) => ({
        userId: p.id, type: 'OFFER', title: input.title, message: input.message, data: { broadcastId: broadcast.id },
      })),
    });
    return { broadcast, people };
  }, { timeout: 30_000 });

  await recordAudit({
    actorId: adminId, actorRole: 'ADMIN', action: 'admin.offer.send', entityType: 'OfferBroadcast', entityId: broadcast.id,
    metadata: { audience: input.audience, city, recipients: people.length },
  });

  // After the commit, and not waited for: thousands of phones take a while.
  void sendPushes(people.map((p) => ({
    token: p.pushToken!, title: input.title, body: input.message, channel: 'offers' as const,
    data: { type: 'OFFER', userId: p.id },
  })));

  return broadcast;
}
