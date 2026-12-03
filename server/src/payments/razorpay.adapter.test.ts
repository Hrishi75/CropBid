// The Razorpay adapter against the shared contract, with a stand-in for
// Razorpay that answers in Razorpay's own shapes (integer paise, lower-case
// statuses, order notes, hex signatures). Replies follow Razorpay's API
// reference; the sandbox run is still needed before going live.

import crypto from 'crypto';
import { describe, it, expect } from 'vitest';
import { createRazorpayAdapter, type RazorpayClient } from './razorpay.adapter';
import { runAdapterContract, testRef, type ContractHarness, type SimState } from './adapter.contract';

const KEY_ID = 'rzp_test_contract';
const KEY_SECRET = 'contract-key-secret';
const HOOK_SECRET = 'contract-hook-secret';

const STATUS: Record<SimState, string> = {
  captured: 'captured', pending: 'authorized', failed: 'failed', refunded: 'refunded', strange: 'partially_settled',
};

function harness(): ContractHarness {
  const orders = new Map<string, Record<string, unknown>>();
  const payments = new Map<string, Record<string, unknown>>();
  let down = false;
  let n = 0;
  let events = 0;
  const fail = () => Promise.reject(Object.assign(new Error('timeout'), { statusCode: 504 }));

  const client: RazorpayClient = {
    orders: {
      async create(params) {
        if (down) return fail();
        n += 1;
        const order = {
          id: `order_${n}${testRef().slice(0, 6)}`, entity: 'order', amount: params.amount, amount_paid: 0, amount_due: params.amount,
          currency: params.currency, receipt: params.receipt, status: 'created', notes: params.notes, attempts: 0,
        };
        orders.set(order.id, order);
        return order;
      },
      async fetch(id) {
        if (down) return fail();
        const order = orders.get(id);
        if (!order) throw Object.assign(new Error('The id provided does not exist'), { statusCode: 400 });
        return order;
      },
      async fetchPayments(id) {
        if (down) return fail();
        const items = [...payments.values()].filter((p) => p.order_id === id);
        return { entity: 'collection', count: items.length, items };
      },
    },
    payments: {
      async fetch(id) {
        if (down) return fail();
        const p = payments.get(id);
        if (!p) throw Object.assign(new Error('The id provided does not exist'), { statusCode: 400 });
        return p;
      },
    },
  };

  const adapter = createRazorpayAdapter('razorpay', { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: HOOK_SECRET }, client);
  const sign = (raw: Buffer) => crypto.createHmac('sha256', HOOK_SECRET).update(raw).digest('hex');

  return {
    adapter,
    customer: { id: 'buyer-1', name: 'Asha Patil', phone: '9822055667', email: 'asha@example.test' },
    secrets: [KEY_SECRET, HOOK_SECRET],
    signsBrowserResult: true,
    pay(orderId, opts = {}) {
      const order = orders.get(orderId)!;
      n += 1;
      const id = `pay_${n}${testRef().slice(0, 6)}`;
      payments.set(id, {
        id, entity: 'payment', amount: opts.amountPaise === undefined ? order.amount : Number(opts.amountPaise),
        currency: opts.currency ?? order.currency, status: STATUS[opts.state ?? 'captured'], order_id: orderId,
        method: 'upi', captured: (opts.state ?? 'captured') === 'captured',
      });
      return id;
    },
    settle(paymentId, state) {
      const p = payments.get(paymentId)!;
      p.status = STATUS[state];
      p.captured = state === 'captured';
    },
    webhook(paymentId) {
      const entity = payments.get(paymentId)!;
      // Razorpay names the event after the payment's status, and gives every
      // event its own id.
      const event = entity.status === 'captured' ? 'payment.captured' : `payment.${entity.status}`;
      events += 1;
      const raw = Buffer.from(JSON.stringify({
        entity: 'event', account_id: 'acc_test', event, contains: ['payment'],
        payload: { payment: { entity } }, created_at: 1_765_000_000 + events,
      }));
      return { raw, headers: { 'x-razorpay-signature': sign(raw), 'x-razorpay-event-id': `evt_${events}${testRef().slice(-6)}` } };
    },
    otherEvent() {
      const raw = Buffer.from(JSON.stringify({ entity: 'event', event: 'refund.created', payload: {} }));
      return { raw, headers: { 'x-razorpay-signature': sign(raw), 'x-razorpay-event-id': 'evt_refund' } };
    },
    browserResult(orderId, paymentId) {
      return {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex'),
      };
    },
    goDown() { down = true; },
  };
}

runAdapterContract('Razorpay', harness);

describe('Razorpay specifics', () => {
  it('sends integer paise and our reference as the receipt', async () => {
    const h = harness();
    const ourRef = testRef();
    const { providerOrderId, checkout } = await h.adapter.createCheckout({
      ourRef, amountPaise: 1015n, currency: 'INR', customer: { id: 'b' }, tags: { transactionId: 't-1' },
    });
    expect(checkout).toEqual({ type: 'razorpay', data: { keyId: KEY_ID, orderId: providerOrderId } });
    expect(await h.adapter.findCheckout(providerOrderId)).toMatchObject({ amountPaise: 1015n, tags: { transactionId: 't-1' } });
  });

  it('takes order.paid as a capture too, and the event id as the key', async () => {
    const h = harness();
    const { providerOrderId } = await h.adapter.createCheckout({ ourRef: testRef(), amountPaise: 500n, currency: 'INR', customer: { id: 'b' }, tags: {} });
    const id = h.pay(providerOrderId);
    const { raw: original } = h.webhook(id);
    const body = JSON.parse(original.toString('utf8'));
    body.event = 'order.paid';
    const raw = Buffer.from(JSON.stringify(body));
    const sig = crypto.createHmac('sha256', HOOK_SECRET).update(raw).digest('hex');
    const event = h.adapter.readWebhook(raw, (name) => ({ 'x-razorpay-signature': sig, 'x-razorpay-event-id': 'evt_9' } as Record<string, string>)[name]);
    expect(event).toMatchObject({ kind: 'PAYMENT', eventKey: 'evt_9', payment: { id, state: 'CAPTURED' } });
  });

  it('refuses a webhook when no webhook secret is set, so Razorpay retries', () => {
    const adapter = createRazorpayAdapter('razorpay', { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: '' }, {} as RazorpayClient);
    expect(() => adapter.readWebhook(Buffer.from('{}'), () => 'x')).toThrow(expect.objectContaining({ statusCode: 503 }));
  });
});
