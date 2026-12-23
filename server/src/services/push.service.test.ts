// =============================================================================
// Phone notifications, against a real Postgres
// =============================================================================
// What has to hold:
//   - a phone belongs to the last account signed in on it, and to nobody after
//     they sign out, however late the sign-out arrives
//   - every write that ends a session for safety takes the phone with it, and
//     an access token that outlives it cannot put the phone back
//   - a push goes only to somebody who wants one, and a phone Google says is
//     gone is forgotten
//   - nothing here ever throws at the code that raised the notification
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';

vi.mock('./securityAlert.service', () => ({
  checkPasswordResetVolume: vi.fn(() => Promise.resolve()),
  recordLoginFailure: vi.fn(),
}));

import { prisma } from '../lib/prisma';
import { changePassword, login, refresh } from './auth.service';
import { resetUserPassword, updateUser } from './admin.service';
import { createNotification } from './notification.service';
import * as push from './push.service';
import { checkReceipts, forgetPhone, isPushToken, sendPushes, setPushPreferences } from './push.service';
import { hashRefreshToken } from '../utils/refreshToken';

const A = 'push-a';
const B = 'push-b';
const ADMIN = 'push-admin';
const ALL = [A, B, ADMIN];
const PHONE = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const OTHER = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

const sessionOf = (id: string) => `session-${id}`;
/** From a phone holding the account's current session, unless told otherwise. */
const registerPhone = (id: string, token: string, session = sessionOf(id)) => push.registerPhone(id, token, session);

const fetchMock = vi.fn();
const row = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const tokenOf = async (id: string) => (await row(id)).pushToken;
const answers = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sent = () => fetchMock.mock.calls.flatMap(([, init]) => JSON.parse(init.body));

async function clean() {
  await prisma.notification.deleteMany({ where: { userId: { in: ALL } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: ALL } } });
  await prisma.user.deleteMany({ where: { id: { in: ALL } } });
}

beforeEach(async () => {
  await clean();
  const password = await bcrypt.hash('password123', 4);
  for (const [i, id] of ALL.entries()) {
    await prisma.user.create({
      data: {
        id, name: id, email: `${id}@test.local`, phone: `980000060${i}`, password,
        refreshToken: hashRefreshToken(sessionOf(id)),
        role: id === ADMIN ? 'ADMIN' : 'CONSUMER',
      },
    });
  }
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url, init) =>
    answers({ data: JSON.parse(init.body).map((_: unknown, n: number) => ({ status: 'ok', id: `r${n}` })) }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(clean);

describe('whose phone it is', () => {
  it('knows a push token from anything else', () => {
    expect(isPushToken(PHONE)).toBe(true);
    for (const bad of ['', 'hello', 'ExponentPushToken[]', `${PHONE} `, 'https://evil.example/x']) {
      expect(isPushToken(bad)).toBe(false);
    }
  });

  it('moves a shared phone to whoever signs in on it next', async () => {
    await registerPhone(A, PHONE);
    await registerPhone(B, PHONE);
    expect([await tokenOf(A), await tokenOf(B)]).toEqual([null, PHONE]);
  });

  it('is on one phone at a time, the latest', async () => {
    await registerPhone(A, PHONE);
    await registerPhone(A, OTHER);
    expect(await tokenOf(A)).toBe(OTHER);
  });

  it('is forgotten on sign-out, and a late sign-out cannot silence the next person', async () => {
    await registerPhone(A, PHONE);
    await registerPhone(B, PHONE);
    await forgetPhone(A, PHONE); // A's sign-out, sent before B but arriving after
    expect(await tokenOf(B)).toBe(PHONE);
    await forgetPhone(B, OTHER); // the wrong phone
    expect(await tokenOf(B)).toBe(PHONE);
    await forgetPhone(B, PHONE);
    expect(await tokenOf(B)).toBeNull();
  });

  it('stays with the next person when a refused claim comes from the last one', async () => {
    await registerPhone(B, PHONE);
    await prisma.user.update({ where: { id: A }, data: { refreshToken: null } }); // A signed out
    await expect(registerPhone(A, PHONE)).rejects.toMatchObject({ statusCode: 401 });
    expect(await tokenOf(B)).toBe(PHONE);
  });

  it('ends up on exactly one account when two claim it at once', async () => {
    for (let round = 0; round < 10; round++) {
      await prisma.user.updateMany({ where: { id: { in: [A, B] } }, data: { pushToken: null } });
      await Promise.all([registerPhone(A, PHONE), registerPhone(B, PHONE)]);
      expect([await tokenOf(A), await tokenOf(B)].filter((t) => t === PHONE)).toHaveLength(1);
    }
  });
});

describe('ending a session takes the phone with it', () => {
  beforeEach(() => registerPhone(A, PHONE));

  it('on a support reset, and the old access token cannot put it back', async () => {
    await resetUserPassword(ADMIN, A);
    expect(await tokenOf(A)).toBeNull();
    await expect(registerPhone(A, PHONE)).rejects.toMatchObject({ statusCode: 401 });
    expect(await tokenOf(A)).toBeNull();
  });

  it('on a suspension', async () => {
    await updateUser(A, { suspended: true });
    expect(await tokenOf(A)).toBeNull();
    await expect(registerPhone(A, PHONE)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('on a password change', async () => {
    await changePassword(A, 'password123', 'another-password');
    expect(await tokenOf(A)).toBeNull();
  });
});

describe('signing in somewhere else', () => {
  const signIn = () => login({ identifier: `${A}@test.local`, password: 'password123' });

  it('to the app takes the account off its old phone, even if the new one says not now', async () => {
    await registerPhone(A, PHONE);
    const { refreshToken } = await signIn();
    await refresh(refreshToken, { appSession: true, signIn: true });
    expect(await tokenOf(A)).toBeNull();
  });

  it('and the old phone cannot put itself back with an access token that still works', async () => {
    const { refreshToken } = await signIn();
    const session = await refresh(refreshToken, { appSession: true, signIn: true });
    await expect(registerPhone(A, PHONE)).rejects.toMatchObject({ statusCode: 401 });
    expect(await tokenOf(A)).toBeNull();
    await registerPhone(A, OTHER, session.refreshToken);
    expect(await tokenOf(A)).toBe(OTHER);
  });

  it('to the website leaves the phone alone, and so does an ordinary refresh', async () => {
    await registerPhone(A, PHONE);
    const { refreshToken } = await signIn();
    expect(await tokenOf(A)).toBe(PHONE);
    await refresh(refreshToken, { appSession: true });
    expect(await tokenOf(A)).toBe(PHONE);
  });
});

describe('what people asked for', () => {
  it('starts with order alerts on and offers off', async () => {
    expect(await row(A)).toMatchObject({ pushUpdates: true, pushOffers: false, pushOffersAt: null });
  });

  it('dates the yes to offers once, and clears it on no', async () => {
    await setPushPreferences(A, { offers: true });
    const first = (await row(A)).pushOffersAt;
    expect(first).toBeInstanceOf(Date);
    await setPushPreferences(A, { offers: true });
    expect((await row(A)).pushOffersAt).toEqual(first);
    expect(await setPushPreferences(A, { offers: false, updates: false })).toEqual({ pushOffers: false, pushUpdates: false });
    expect((await row(A)).pushOffersAt).toBeNull();
  });
});

describe('sending', () => {
  const alert = { userId: A, type: 'DELIVERY_UPDATE', title: 'On the way', message: 'Your tomatoes are on the way' };

  it('puts a bell notification on the phone', async () => {
    await registerPhone(A, PHONE);
    const bell = await createNotification(alert);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([
      expect.objectContaining({
        to: PHONE,
        title: 'On the way',
        body: 'Your tomatoes are on the way',
        channelId: 'updates',
        data: { notificationId: bell.id, type: 'DELIVERY_UPDATE', userId: A },
      }),
    ]);
  });

  it('sends nothing with no phone, with alerts off, or to a suspended account', async () => {
    const quiet = async () => {
      await createNotification(alert);
      await new Promise((r) => setTimeout(r, 60));
      expect(fetchMock).not.toHaveBeenCalled();
    };
    await quiet();
    await registerPhone(A, PHONE);
    await setPushPreferences(A, { updates: false });
    await quiet();
    await prisma.user.update({ where: { id: A }, data: { pushUpdates: true, suspended: true } });
    await quiet();
  });

  it('forgets a phone the app was removed from, told now or in the receipt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gone = { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } };
    const message = { token: PHONE, title: 't', body: 'b', channel: 'updates' as const };

    await registerPhone(A, PHONE);
    fetchMock.mockResolvedValueOnce(answers({ data: [gone] }));
    await sendPushes([message]);
    expect(await tokenOf(A)).toBeNull();

    await registerPhone(A, PHONE);
    fetchMock.mockResolvedValueOnce(answers({ data: [{ status: 'ok', id: 'late' }] }));
    await sendPushes([message]);
    await checkReceipts(Date.now() + 60_000); // too soon to ask
    expect(await tokenOf(A)).toBe(PHONE);
    // Every receipt asked for by an earlier test is answered here too, as fine.
    fetchMock.mockResolvedValueOnce(answers({ data: { late: gone } }));
    await checkReceipts(Date.now() + 16 * 60_000);
    expect(await tokenOf(A)).toBeNull();
  });

  it('sends in hundreds, and one failed hundred does not stop the rest', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(answers({}, 400));
    await sendPushes(
      Array.from({ length: 250 }, () => ({ token: OTHER, title: 't', body: 'b', channel: 'offers' as const })),
    );
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).length)).toEqual([100, 100, 50]);
  });

  it('stays inside the size a phone accepts, in Marathi too', async () => {
    await sendPushes([{ token: OTHER, title: 'क'.repeat(5000), body: 'क'.repeat(5000), channel: 'updates' }]);
    const [{ title, body }] = sent();
    expect(Buffer.byteLength(title + body)).toBeLessThan(4096 - 500);
  });

  it('never throws at the caller, even with Expo down', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await registerPhone(A, PHONE);
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(createNotification(alert)).resolves.toMatchObject({ title: 'On the way' });
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    // An address, not a secret, but not one for the log either.
    expect(JSON.stringify(log.mock.calls)).not.toContain(PHONE);
  });
});
