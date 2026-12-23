// =============================================================================
// The phone endpoints: only for the account they were started for
// =============================================================================
// People share phones, and a slow request started by one account can leave the
// app carrying the next one's credentials. It names who it was for, and a
// mismatch must change nothing. Signing in to the app is the other half: it is
// what takes the account off its last phone (push.service.test).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../services/push.service', async (original) => ({
  isPushToken: (await original<typeof import('../services/push.service')>()).isPushToken,
  registerPhone: vi.fn(),
  setPushPreferences: vi.fn(),
}));
vi.mock('../services/auth.service', () => ({ login: vi.fn(), refresh: vi.fn() }));

import * as push from '../services/push.service';
import * as authService from '../services/auth.service';
import { registerPhone, setPreferences } from './notification.controller';
import { loginHandler } from './auth.controller';

const PHONE = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';

type Handler = typeof registerPhone;
async function call(handler: Handler, body: object, headers: Record<string, string> = {}) {
  const res = { json: vi.fn(), cookie: vi.fn(), status: vi.fn().mockReturnThis() };
  const next = vi.fn();
  await handler(
    { body, headers, user: { userId: 'b' }, get: (h: string) => headers[h] } as unknown as Request,
    res as unknown as Response,
    next,
  );
  expect(next).not.toHaveBeenCalled();
  return res;
}

beforeEach(() => { vi.clearAllMocks(); });

describe('registering a phone', () => {
  const session = { 'x-refresh-token': 'held-by-the-phone' };

  it('passes on the session the phone holds', async () => {
    await call(registerPhone, { userId: 'b', token: PHONE }, session);
    expect(push.registerPhone).toHaveBeenCalledWith('b', PHONE, 'held-by-the-phone');
  });

  it('refuses one started for another account, or with no session', async () => {
    expect((await call(registerPhone, { userId: 'a', token: PHONE }, session)).status).toHaveBeenCalledWith(403);
    expect((await call(registerPhone, { token: PHONE }, session)).status).toHaveBeenCalledWith(400);
    expect((await call(registerPhone, { userId: 'b', token: PHONE })).status).toHaveBeenCalledWith(401);
    expect(push.registerPhone).not.toHaveBeenCalled();
  });
});

describe('choosing what to get', () => {
  it('is refused for another account, so nobody is signed up for offers by someone else', async () => {
    expect((await call(setPreferences, { userId: 'a', offers: true })).status).toHaveBeenCalledWith(403);
    expect(push.setPushPreferences).not.toHaveBeenCalled();
    await call(setPreferences, { userId: 'b', offers: true });
    expect(push.setPushPreferences).toHaveBeenCalledWith('b', expect.objectContaining({ offers: true }));
  });
});

describe('signing in', () => {
  beforeEach(() => {
    vi.mocked(authService.login).mockResolvedValue({ user: {}, accessToken: 'x', refreshToken: 'fresh' } as never);
    vi.mocked(authService.refresh).mockResolvedValue({ user: {}, accessToken: 'y', refreshToken: 'long' } as never);
  });
  const body = { identifier: 'b@test.local', password: 'password123' };

  it('to the app is marked as one, which is what drops the old phone', async () => {
    await call(loginHandler as Handler, body, { 'x-client': 'mobile' });
    expect(authService.refresh).toHaveBeenCalledWith('fresh', { appSession: true, signIn: true });
  });

  it('to the website is not', async () => {
    await call(loginHandler as Handler, body);
    expect(authService.refresh).not.toHaveBeenCalled();
  });
});
