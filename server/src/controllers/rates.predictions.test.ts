// =============================================================================
// The forecast is a preview for a guest and whole for a signed-in account
// =============================================================================
// Real HTTP against the real router, because the limit is worth nothing unless
// it holds for someone calling the endpoint directly.
// =============================================================================

import express from 'express';
import type { AddressInfo } from 'net';
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import type { CommodityRate } from '../services/rates.service';

const rates: CommodityRate[] = [];

vi.mock('../services/rates.service', () => ({
  getAllRates: vi.fn(async () => ({ date: '30/11/2026', live: true, states: [], groups: [], rates })),
  getMarketBreakdown: vi.fn(async (commodity: string) => ({ commodity, count: 30, records: [] })),
}));
vi.mock('../lib/prisma', () => ({
  prisma: {
    listing: { groupBy: vi.fn(async () => []) },
    bid: { findMany: vi.fn(async () => []) },
  },
}));

const { default: ratesRoutes } = await import('../routes/rates.routes');
const { errorHandler } = await import('../middleware/errorHandler');
const { generateTokens } = await import('../utils/jwt');

const app = express();
app.use('/api/rates', ratesRoutes);
app.use(errorHandler);
const server = app.listen(0);
afterAll(() => { server.close(); });

async function call(token?: string) {
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/rates/predictions`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
}

function fill(n: number) {
  rates.length = 0;
  for (let i = 0; i < n; i += 1) {
    rates.push({
      commodity: `Crop ${i}`, label: `Crop ${i}`, emoji: '🥬', group: 'vegetables', unit: 'KG',
      modal: 20, min: 18, max: 22, usual: 20, usualDays: 10, changePct: -i,
      mandis: 30, source: 'national', state: null, date: '30/11/2026',
    });
  }
}

beforeEach(() => fill(12));

describe('GET /api/rates/predictions', () => {
  it('gives a guest the first five crops of the full list, and says how many there are', async () => {
    const guest = await call();
    const full = await call(generateTokens('u1', 'CONSUMER').accessToken);
    expect(guest.status).toBe(200);
    expect(guest.body).toMatchObject({ locked: true, total: 12 });
    expect(guest.body.predictions).toHaveLength(5);
    expect(guest.body.predictions).toEqual(full.body.predictions.slice(0, 5));
  });

  it('gives a signed-in account every crop, whatever its role', async () => {
    for (const role of ['CONSUMER', 'FARMER', 'BUYER'] as const) {
      const { status, body } = await call(generateTokens('u1', role).accessToken);
      expect(status).toBe(200);
      expect(body).toMatchObject({ locked: false, total: 12 });
      expect(body.predictions).toHaveLength(12);
    }
  });

  it('refuses a bad token rather than answering as a guest, so the client refreshes', async () => {
    expect((await call('not-a-token')).status).toBe(401);
  });

  it('is never cached, because a login changes the answer', async () => {
    expect((await call()).cache).toBe('no-store');
    expect((await call(generateTokens('u1', 'CONSUMER').accessToken)).cache).toBe('no-store');
  });

  it('is not locked when there is nothing more to see', async () => {
    fill(4);
    expect((await call()).body).toMatchObject({ locked: false, total: 4 });
  });
});
