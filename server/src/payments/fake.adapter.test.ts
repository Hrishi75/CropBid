// The fake adapter against the shared contract. It is deliberately unlike both
// real providers (rupee text, its own status words, an email it insists on, no
// signed browser result), so a contract that only passes for Razorpay-shaped
// or Cashfree-shaped providers fails here first.

import crypto from 'crypto';
import { createFakeAdapter, type FakeProvider } from './fake.adapter';
import { runAdapterContract, type ContractHarness, type SimState } from './adapter.contract';
import { rupeesText } from './amounts';

const WORD: Record<SimState, string> = { captured: 'ok', pending: 'wait', failed: 'no', refunded: 'back', strange: 'huh' };

function harness(): ContractHarness {
  const fake: FakeProvider = createFakeAdapter('fake', 'fake-hook-secret');
  return {
    adapter: fake,
    customer: { id: 'buyer', email: 'buyer@example.test', phone: '9822055667', name: 'Buyer' },
    secrets: ['fake-hook-secret'],
    signsBrowserResult: false,
    pay: (orderId, opts = {}) => fake.pay(orderId, {
      word: WORD[opts.state ?? 'captured'],
      rupees: opts.amountPaise === undefined ? undefined : rupeesText(opts.amountPaise),
      currency: opts.currency?.toUpperCase(),
    }),
    settle: (id, state) => fake.settle(id, WORD[state]),
    webhook: (id) => fake.webhook(id),
    otherEvent: () => {
      const raw = Buffer.from(JSON.stringify({ what: 'hello' }));
      return { raw, headers: { 'x-fake-sig': crypto.createHmac('sha256', 'fake-hook-secret').update(raw).digest('hex') } };
    },
    browserResult: (orderId) => ({ ticket: orderId }),
    goDown: () => { fake.down = true; },
  };
}

runAdapterContract('Fake', harness);
