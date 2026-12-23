// =============================================================================
// Offers, against a real Postgres
// =============================================================================
// Only people who said yes, only the group chosen, and never more than two in
// a week to anybody, however the sends are split up or raced.
//
// Every delete here is limited to rows this file made. Offers another run left
// behind would count towards the weekly limit and fail these loudly, which is
// better than a test that empties a table it does not own.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

import { prisma } from '../lib/prisma';
import { getOffersPage, sendOffer } from './offerBroadcast.service';

const ADMIN = 'offer-admin';
const MINE = { sentById: ADMIN };
const ids = ['offer-nagpur', 'offer-pune', 'offer-farm', 'offer-shop', 'offer-buyer', 'offer-no', 'offer-nophone', 'offer-suspended'];
const token = (n: number) => `ExponentPushToken[offer${String(n).padStart(17, '0')}]`;
const fetchMock = vi.fn();

async function clean() {
  await prisma.offerBroadcast.deleteMany({ where: MINE });
  await prisma.auditLog.deleteMany({ where: { actorId: ADMIN } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

beforeEach(async () => {
  await clean();
  const user = (i: number, data: object) =>
    prisma.user.create({
      data: { id: ids[i], name: ids[i], email: `${ids[i]}@test.local`, role: 'CONSUMER', pushOffers: true, pushToken: token(i), ...data },
    });
  await user(0, { location: 'nagpur' });
  await user(1, { location: 'Pune' });
  await user(2, { role: 'FARMER', farmerProfile: { create: { state: 'Maharashtra', sellerType: 'FARMER' } } });
  await user(3, { role: 'FARMER', farmerProfile: { create: { state: 'Maharashtra', sellerType: 'LOCAL_SHOP' } } });
  await user(4, { role: 'BUYER' });
  await user(5, { pushOffers: false });
  await user(6, { pushToken: null });
  await user(7, { suspended: true });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_u, init) =>
    new Response(JSON.stringify({ data: JSON.parse(init.body).map(() => ({ status: 'ok' })) })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(clean);

type Offer = Parameters<typeof sendOffer>[1];
const offer = (over: Partial<Offer> = {}) =>
  sendOffer(ADMIN, { title: 'New shop', message: 'Open today', audience: 'SHOPPERS', ...over });
const told = async (title = 'New shop') =>
  (await prisma.notification.findMany({ where: { type: 'OFFER', title, userId: { in: ids } }, select: { userId: true } }))
    .map((n) => n.userId)
    .sort();

describe('who gets an offer', () => {
  it('only those who said yes, with a phone, and not suspended', async () => {
    const sent = await offer({ audience: 'EVERYONE' });
    expect(sent.recipients).toBe(5);
    expect(await told()).toEqual(ids.slice(0, 5).sort());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const pushed = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(pushed.map((m: { to: string }) => m.to).sort()).toEqual([0, 1, 2, 3, 4].map(token).sort());
    expect(pushed[0].channelId).toBe('offers');
  });

  it.each<[Offer['audience'], string[]]>([
    ['SHOPPERS', ['offer-nagpur', 'offer-pune']],
    ['FARMS', ['offer-farm']],
    ['SHOPS', ['offer-shop']],
    ['BUYERS', ['offer-buyer']],
  ])('%s reaches that group alone', async (audience, expected) => {
    await offer({ audience });
    expect(await told()).toEqual(expected);
  });

  it('narrows shoppers to a city we deliver in, and refuses any other use of a city', async () => {
    await offer({ city: 'Nagpur' });
    expect(await told()).toEqual(['offer-nagpur']);
    await expect(offer({ city: 'Pune' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(offer({ audience: 'FARMS', city: 'Nagpur' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('says so when nobody has asked for offers, and records nothing', async () => {
    await expect(offer({ audience: 'WHOLESALERS' })).rejects.toMatchObject({ code: 'OFFER_NOBODY' });
    expect(await prisma.offerBroadcast.count({ where: MINE })).toBe(0);
  });

  it('tells the page how many phones each group reaches', async () => {
    const { reach } = await getOffersPage();
    expect(reach).toMatchObject({ EVERYONE: 5, SHOPPERS: 2, 'SHOPPERS:Nagpur': 1, FARMS: 1, SHOPS: 1, WHOLESALERS: 0, BUYERS: 1 });
  });
});

describe('two a week', () => {
  it('refuses a third, counting messages to everyone against each group', async () => {
    await offer({ title: 'one' });
    await offer({ title: 'two', audience: 'EVERYONE' });
    await expect(offer({ title: 'three' })).rejects.toMatchObject({ code: 'OFFER_LIMIT' });
    await expect(offer({ title: 'three', audience: 'EVERYONE' })).rejects.toMatchObject({ code: 'OFFER_LIMIT' });
    await offer({ title: 'three', audience: 'FARMS' }); // farms have had one
  });

  it('opens again after a week', async () => {
    await offer({ title: 'one' });
    await offer({ title: 'two' });
    await prisma.offerBroadcast.updateMany({
      where: { ...MINE, title: 'one' },
      data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) },
    });
    await expect(offer({ title: 'three' })).resolves.toMatchObject({ recipients: 2 });
  });

  it('refuses the same message twice, which is what a double click sends', async () => {
    const both = await Promise.allSettled([offer(), offer()]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await told()).toEqual(['offer-nagpur', 'offer-pune']);
  });

  it('holds when several are sent at once', async () => {
    for (let round = 0; round < 5; round++) {
      await prisma.offerBroadcast.deleteMany({ where: MINE });
      const all = await Promise.allSettled([1, 2, 3, 4].map((n) => offer({ title: `race ${round}-${n}` })));
      expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    }
  });
});
