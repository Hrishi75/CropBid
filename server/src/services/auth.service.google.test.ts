// =============================================================================
// Sign in with Google: who it finds, who it links, who it refuses
// =============================================================================
// Google itself is stood in for (verifyGoogleIdToken is mocked): what is under
// test is what the database holds afterwards, so this runs against a real
// Postgres like the address book does. The link is a conditional write, and the
// only way to know it holds when two first sign-ins race is to commit and look.
// =============================================================================
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../utils/googleIdToken', () => ({ verifyGoogleIdToken: vi.fn() }));

import { prisma } from '../lib/prisma';
import { verifyGoogleIdToken } from '../utils/googleIdToken';
import { changePassword, getCurrentUser, signInWithGoogle } from './auth.service';
import { hashRefreshToken } from '../utils/refreshToken';
import { POLICY_VERSION } from '../utils/consent';

const verify = verifyGoogleIdToken as unknown as ReturnType<typeof vi.fn>;
const DOMAIN = '@google-signin.test';
const SUB = 'google-sub-asha';

function googleSays(email: string, sub = SUB, name: string | null = 'Asha Patil') {
  verify.mockResolvedValue({ sub, email, name });
}

async function cleanUp() {
  const users = await prisma.user.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

beforeEach(async () => {
  verify.mockReset();
  await cleanUp();
});

afterAll(async () => {
  await cleanUp();
  await prisma.$disconnect();
});

describe('a new person', () => {
  it('gets a shopper account with no password, linked to their Google id', async () => {
    googleSays(`Asha${DOMAIN}`);
    const result = await signInWithGoogle('token', true);

    expect(result.created).toBe(true);
    const row = await prisma.user.findFirstOrThrow({ where: { googleId: SUB } });
    expect(row).toMatchObject({ role: 'CONSUMER', password: null, name: 'Asha Patil', email: `asha${DOMAIN}` });
    expect(row.refreshToken).toBe(hashRefreshToken(result.refreshToken));
  });

  it('never sends the Google id back', async () => {
    googleSays(`asha${DOMAIN}`);
    const result = await signInWithGoogle('token', true);
    expect(result.user).not.toHaveProperty('googleId');
    expect(result.user).not.toHaveProperty('password');
  });

  it('is named after their email when Google gives no name', async () => {
    googleSays(`kisan.r${DOMAIN}`, SUB, null);
    await signInWithGoogle('token', true);
    expect((await prisma.user.findFirstOrThrow({ where: { googleId: SUB } })).name).toBe('kisan.r');
  });

  it('comes back to the same account next time', async () => {
    googleSays(`asha${DOMAIN}`);
    const first = await signInWithGoogle('token', true);
    const second = await signInWithGoogle('token', true);
    expect(second.created).toBe(false);
    expect(second.user.id).toBe(first.user.id);
  });
});

// The sign-up tickbox (utils/consent.ts): asked of a new account only, and
// required, because no Google sign-in client predates it.
// The website asks a Google account for a phone on this flag, so every path
// in must report it, the first link most of all: that response is built from
// the row as read before the link was written. Review caught it reporting false.
describe('googleLinked', () => {
  it('is true for a new account, a first link and a returning one', async () => {
    googleSays(`asha${DOMAIN}`);
    expect((await signInWithGoogle('token', true)).user).toMatchObject({ googleLinked: true });
    expect((await signInWithGoogle('token')).user).toMatchObject({ googleLinked: true });

    await prisma.user.create({ data: { name: 'Ravi', email: `ravi${DOMAIN}`, password: 'hash', role: 'CONSUMER' } });
    googleSays(`ravi${DOMAIN}`, 'google-sub-ravi');
    expect((await signInWithGoogle('token')).user).toMatchObject({ googleLinked: true });
  });
});

// Settings hides "Current password" on this flag: with the box shown, an
// account that never had a password could not set one.
describe('hasPassword', () => {
  it('is false for a Google account and true once it has set one', async () => {
    googleSays(`asha${DOMAIN}`);
    const { user } = await signInWithGoogle('token', true);
    expect(user).toMatchObject({ hasPassword: false });

    await changePassword(user.id, '', 'NewPassw0rd');
    const after = await getCurrentUser(user.id);
    expect(after).toMatchObject({ hasPassword: true });
    expect(after).not.toHaveProperty('password');
  });

  it('is false after a first link, which removes the password', async () => {
    await prisma.user.create({ data: { name: 'Ravi', email: `ravi${DOMAIN}`, password: 'hash', role: 'CONSUMER' } });
    googleSays(`ravi${DOMAIN}`, 'google-sub-ravi');
    expect((await signInWithGoogle('token')).user).toMatchObject({ hasPassword: false });
  });
});

describe('consent', () => {
  it('refuses a new account without the tickbox, and makes nothing', async () => {
    googleSays(`asha${DOMAIN}`);
    await expect(signInWithGoogle('token')).rejects.toMatchObject({ statusCode: 400, code: 'CONSENT_REQUIRED' });
    await expect(signInWithGoogle('token', false)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(await prisma.user.count({ where: { email: `asha${DOMAIN}` } })).toBe(0);
  });

  it('records when it was given and to which policy', async () => {
    googleSays(`asha${DOMAIN}`);
    await signInWithGoogle('token', true);
    const row = await prisma.user.findFirstOrThrow({ where: { googleId: SUB } });
    expect(row.consentAt).toBeInstanceOf(Date);
    expect(row.consentVersion).toBe(POLICY_VERSION);
  });

  it('is not asked of an account that already exists', async () => {
    googleSays(`asha${DOMAIN}`);
    await signInWithGoogle('token', true);
    const again = await signInWithGoogle('token');
    expect(again.created).toBe(false);
  });

  it('is not asked when Google links an account that has the email', async () => {
    await prisma.user.create({ data: { name: 'Asha', email: `asha${DOMAIN}`, password: 'hash', role: 'CONSUMER' } });
    googleSays(`asha${DOMAIN}`);
    expect((await signInWithGoogle('token')).created).toBe(false);
  });
});

describe('an account that already has the email', () => {
  async function passwordAccount(email: string, extra: Record<string, unknown> = {}) {
    return prisma.user.create({
      data: { name: 'Asha', email, password: 'hash', role: 'CONSUMER', refreshToken: 'old-session', ...extra },
    });
  }

  it('is linked and signed in, whatever the case of the stored address', async () => {
    const existing = await passwordAccount(`Asha${DOMAIN}`);
    googleSays(`asha${DOMAIN}`);

    const result = await signInWithGoogle('token');

    expect(result).toMatchObject({ created: false, passwordRemoved: true });
    expect(result.user.id).toBe(existing.id);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    expect(row.googleId).toBe(SUB);
    expect(row.refreshToken).toBe(hashRefreshToken(result.refreshToken));
    expect(await prisma.auditLog.count({ where: { entityId: existing.id, action: 'auth.google.linked' } })).toBe(1);
  });

  // Nobody proved who chose the password. Left in place, whoever registered
  // the address before its owner arrived could still sign in, change it, or
  // delete the account. Same for a reset link or a support reset in flight.
  it('loses its password, and every way to set one that it did not choose', async () => {
    const existing = await passwordAccount(`asha${DOMAIN}`, {
      passwordResetToken: `reset-${Date.now()}`,
      passwordResetExpires: new Date(Date.now() + 3_600_000),
      mustChangePassword: true,
      passwordResetAt: new Date(),
    });
    googleSays(`asha${DOMAIN}`);

    const result = await signInWithGoogle('token');

    const row = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    expect(row).toMatchObject({
      password: null, passwordResetToken: null, passwordResetExpires: null,
      mustChangePassword: false, passwordResetAt: null,
    });
    // The session handed back is a whole one, not a change-your-password one.
    expect(result.user).toMatchObject({ mustChangePassword: false });
  });

  it('keeps the password of an account already linked to this Google id', async () => {
    const existing = await passwordAccount(`asha${DOMAIN}`, { googleId: SUB });
    googleSays(`asha${DOMAIN}`);

    const result = await signInWithGoogle('token');

    expect(result).toMatchObject({ passwordRemoved: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: existing.id } })).password).toBe('hash');
  });

  // Rows from before emails were normalised can differ by case alone. The one
  // that matches Google's address exactly must win over an older look-alike.
  it('prefers the exact address over an older one differing only by case', async () => {
    await passwordAccount(`Asha${DOMAIN}`);
    const exact = await passwordAccount(`asha${DOMAIN}`);
    googleSays(`asha${DOMAIN}`);

    const result = await signInWithGoogle('token');

    expect(result.user.id).toBe(exact.id);
  });

  it('is found by Google id even after the Google address changes', async () => {
    const existing = await passwordAccount(`asha${DOMAIN}`, { googleId: SUB });
    googleSays(`asha.new${DOMAIN}`);
    const result = await signInWithGoogle('token');
    expect(result.user.id).toBe(existing.id);
  });

  it('is refused when it is linked to a different Google account', async () => {
    await passwordAccount(`asha${DOMAIN}`, { googleId: 'somebody-else' });
    googleSays(`asha${DOMAIN}`);
    await expect(signInWithGoogle('token')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('is refused when it is an admin', async () => {
    const admin = await passwordAccount(`asha${DOMAIN}`, { role: 'ADMIN' });
    googleSays(`asha${DOMAIN}`);
    await expect(signInWithGoogle('token')).rejects.toMatchObject({ statusCode: 403 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).googleId).toBeNull();
  });

  it('is refused when it is suspended, and not linked', async () => {
    const suspended = await passwordAccount(`asha${DOMAIN}`, { suspended: true });
    googleSays(`asha${DOMAIN}`);
    await expect(signInWithGoogle('token')).rejects.toMatchObject({ statusCode: 403 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suspended.id } })).googleId).toBeNull();
  });

  // Two first sign-ins at once both find the account by email with no link.
  // Two different Google accounts (an address can move between them) must not
  // both get in: exactly one is linked and holds the session, and the other is
  // told to try again, which then refuses it as a different Google account.
  // Ten rounds asserting who won, because one round can serialise by accident.
  it('is linked to exactly one Google account when two race for it', async () => {
    verify.mockImplementation(async (credential: string) => ({
      sub: `sub-${credential}`, email: `asha${DOMAIN}`, name: 'Asha',
    }));
    for (let round = 0; round < 10; round++) {
      await cleanUp();
      const existing = await passwordAccount(`asha${DOMAIN}`);

      const results = await Promise.allSettled([signInWithGoogle('a'), signInWithGoogle('b')]);

      const won = results.flatMap((r, i) => (r.status === 'fulfilled' ? [{ i, value: r.value }] : []));
      expect(won).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason).toMatchObject({ statusCode: 409 });

      const row = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
      expect(row.googleId).toBe(`sub-${['a', 'b'][won[0].i]}`);
      expect(row.refreshToken).toBe(hashRefreshToken(won[0].value.refreshToken));
    }
  });
});
