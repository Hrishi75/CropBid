// =============================================================================
// The address book: a save runs only as the person who started it
// =============================================================================
// Checkout saves in the background, so a save can still be waiting when the
// shopper leaves and somebody else signs in on the same phone. It then goes out
// with the new person's token, and would put the first one's address, phone and
// exact door in the second one's book. It names who it was for (X-For-User):
//
//   1. Named for somebody else, every route refuses and nothing is read or
//      written.
//   2. Named for the person signed in, it works.
//   3. With no name it works, because older app builds send none.
//
// Real HTTP against the real routes, so a route that lost the check fails here.
// =============================================================================

import express from 'express';
import type { AddressInfo } from 'net';
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../services/address.service', () => ({
  listAddresses: vi.fn(async () => []),
  createAddress: vi.fn(async () => ({ id: 'a1' })),
  updateAddress: vi.fn(async () => ({ id: 'a1' })),
  setDefaultAddress: vi.fn(async () => ({ id: 'a1' })),
  deleteAddress: vi.fn(async () => undefined),
}));

import * as service from '../services/address.service';
import addressRoutes from './address.routes';
import { errorHandler } from '../middleware/errorHandler';
import { generateTokens } from '../utils/jwt';

const app = express();
app.use(express.json());
app.use('/addresses', addressRoutes);
app.use(errorHandler);
const server = app.listen(0);
afterAll(() => { server.close(); });

// Whoever is signed in on the phone now.
const token = generateTokens('second', 'CONSUMER').accessToken;
const HOME = {
  label: 'My home', line: '12 Ramdaspeth, 440010', city: 'Nagpur',
  spot: { lat: 21.130712, lng: 79.066934 },
};

async function call(method: string, path: string, forUser?: string) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/addresses${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(forUser ? { 'x-for-user': forUser } : {}),
    },
    ...(method === 'POST' || method === 'PUT' ? { body: JSON.stringify(HOME) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const ROUTES: Array<[string, string, keyof typeof service, number]> = [
  ['GET', '', 'listAddresses', 200],
  ['POST', '', 'createAddress', 201],
  ['PUT', '/a1', 'updateAddress', 200],
  ['PATCH', '/a1/default', 'setDefaultAddress', 200],
  ['DELETE', '/a1', 'deleteAddress', 204],
];

beforeEach(() => { vi.clearAllMocks(); });

describe.each(ROUTES)('%s /addresses%s', (method, path, does, ok) => {
  it('is refused when it was started for another account', async () => {
    const r = await call(method, path, 'first');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('ANOTHER_ACCOUNT');
    expect(service[does]).not.toHaveBeenCalled();
  });

  it('works for the account it names, and from a build that names none', async () => {
    expect((await call(method, path, 'second')).status).toBe(ok);
    expect((await call(method, path)).status).toBe(ok);
    expect(service[does]).toHaveBeenCalledTimes(2);
    expect(vi.mocked(service[does]).mock.calls.every((c) => c[0] === 'second')).toBe(true);
  });
});
