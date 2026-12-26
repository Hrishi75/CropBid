// =============================================================================
// The AI helper and voice are off, on every route that reaches them
// =============================================================================
// The screens show them locked, but app builds and tabs from before the lock do
// not know that, so the refusal has to be the server's. Three things have to
// hold:
//
//   1. Off, every way in is a 403 with a code, and no service runs. Not a 401,
//      which the clients read as "sign in again".
//   2. Off, a record of an old negotiation can still be read, and the voice
//      button of an old tab is told to hide itself.
//   3. On, they work as before.
//
// Real HTTP against the real routes, so a route that lost the check fails here.
// =============================================================================

import express from 'express';
import type { AddressInfo } from 'net';
import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../lib/prisma', () => ({
  prisma: {
    farmerProfile: { findUnique: vi.fn(async () => ({ status: 'APPROVED' })) },
    buyerProfile: { findUnique: vi.fn(async () => ({ status: 'APPROVED' })) },
  },
}));
vi.mock('../services/agent.service', () => ({
  getAgentConfig: vi.fn(async () => ({ active: false })),
  updateAgentConfig: vi.fn(async () => ({ active: false })),
  toggleAgent: vi.fn(async () => ({ active: true })),
}));
vi.mock('../services/negotiation.service', () => ({
  startNegotiation: vi.fn(async () => ({ id: 'n1' })),
  getMyNegotiations: vi.fn(async () => []),
  getNegotiationByBid: vi.fn(async () => ({ id: 'n1' })),
  getNegotiation: vi.fn(async () => ({ id: 'n1' })),
}));
vi.mock('../services/voice.service', () => ({
  draftListingFromAudio: vi.fn(async () => ({})),
  draftRequirementFromAudio: vi.fn(async () => ({})),
}));
vi.mock('../services/aiPlan.service', () => ({
  getAiPlan: vi.fn(async () => ({ open: false, interested: false })),
  setAiPlanInterest: vi.fn(async (_id: string, interested: boolean) => ({ open: false, interested })),
}));

import { config } from '../config';
import * as agent from '../services/agent.service';
import * as negotiation from '../services/negotiation.service';
import * as voice from '../services/voice.service';
import * as aiPlan from '../services/aiPlan.service';
import agentRoutes from './agent.routes';
import aiPlanRoutes from './aiPlan.routes';
import negotiationRoutes from './negotiation.routes';
import voiceRoutes from './voice.routes';
import { errorHandler } from '../middleware/errorHandler';
import { generateTokens } from '../utils/jwt';

const app = express();
app.use(express.json());
app.use('/agent', agentRoutes);
app.use('/ai-plan', aiPlanRoutes);
app.use('/negotiations', negotiationRoutes);
app.use('/voice', voiceRoutes);
app.use(errorHandler);
const server = app.listen(0);

const settings = config as { aiFeaturesOpen: boolean; sarvamApiKey: string };
const before = { open: settings.aiFeaturesOpen, key: settings.sarvamApiKey };
afterAll(() => {
  settings.aiFeaturesOpen = before.open;
  settings.sarvamApiKey = before.key;
  server.close();
});

const token = {
  FARMER: generateTokens('f1', 'FARMER').accessToken,
  BUYER: generateTokens('b1', 'BUYER').accessToken,
  CONSUMER: generateTokens('c1', 'CONSUMER').accessToken,
};

async function call(method: string, path: string, role: keyof typeof token | null = 'FARMER', body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: {
      ...(role ? { authorization: `Bearer ${token[role]}` } : {}),
      'content-type': 'application/json',
    },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return { status: res.status, body: await res.json() };
}

const LOCKED: [string, string, keyof typeof token][] = [
  ['GET', '/agent/config', 'FARMER'],
  ['PUT', '/agent/config', 'FARMER'],
  ['POST', '/agent/toggle', 'BUYER'],
  ['POST', '/negotiations/start', 'BUYER'],
  ['POST', '/voice/listing-draft', 'FARMER'],
  ['POST', '/voice/requirement-draft', 'BUYER'],
];

beforeEach(() => {
  vi.clearAllMocks();
  settings.aiFeaturesOpen = false;
  settings.sarvamApiKey = 'set';
});

describe('while the AI plan is off', () => {
  it.each(LOCKED)('%s %s is refused', async (method, path, role) => {
    const res = await call(method, path, role, { bidId: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('AI_PLAN_COMING_SOON');
    for (const fn of [...Object.values(agent), negotiation.startNegotiation, ...Object.values(voice)]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('still tells a signed-out request to sign in', async () => {
    expect((await call('GET', '/agent/config', null)).status).toBe(401);
  });

  it('leaves old negotiations readable', async () => {
    expect((await call('GET', '/negotiations')).status).toBe(200);
    expect((await call('GET', '/negotiations/n1')).status).toBe(200);
  });

  it('tells an old tab to hide its microphone, even with a speech key set', async () => {
    const res = await call('GET', '/voice/status');
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
  });
});

describe('while it is on', () => {
  it('lets the helper and voice through', async () => {
    settings.aiFeaturesOpen = true;
    expect((await call('POST', '/agent/toggle', 'BUYER')).status).toBe(200);
    expect((await call('GET', '/voice/status')).body.enabled).toBe(true);
    // Past the lock: refused for having no recording, not for the plan.
    const draft = await call('POST', '/voice/listing-draft');
    expect(draft.body.code).not.toBe('AI_PLAN_COMING_SOON');
  });

  it('has no microphone without a speech key, as before', async () => {
    settings.aiFeaturesOpen = true;
    settings.sarvamApiKey = '';
    expect((await call('GET', '/voice/status')).body.enabled).toBe(false);
  });
});

describe('"Tell me when it\'s ready"', () => {
  it('is saved for the person signed in, and can be taken back', async () => {
    expect((await call('PUT', '/ai-plan/interest', 'FARMER', { interested: true })).body.interested).toBe(true);
    expect(aiPlan.setAiPlanInterest).toHaveBeenLastCalledWith('f1', true);
    await call('PUT', '/ai-plan/interest', 'FARMER', { interested: false });
    expect(aiPlan.setAiPlanInterest).toHaveBeenLastCalledWith('f1', false);
  });

  it('refuses anything but true or false', async () => {
    expect((await call('PUT', '/ai-plan/interest', 'FARMER', { interested: 'yes' })).status).toBe(400);
    expect(aiPlan.setAiPlanInterest).not.toHaveBeenCalled();
  });

  it('is not for households, who are shown no AI', async () => {
    expect((await call('GET', '/ai-plan', 'CONSUMER')).status).toBe(403);
  });
});
