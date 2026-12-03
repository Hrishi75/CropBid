// The Cashfree adapter against the shared contract, with a stand-in for
// Cashfree's PG API (version 2026-01-01) answering in its own shapes: rupees
// with decimals, upper-case statuses, our own order id, order_tags, and a
// base64 webhook signature over timestamp + body. Replies follow Cashfree's
// API reference; NOT yet checked against its sandbox.

import crypto from 'crypto';
import { describe, it, expect } from 'vitest';
import { CASHFREE_API_VERSION, cashfreePhone, createCashfreeAdapter, type FetchLike } from './cashfree.adapter';
import { runAdapterContract, type ContractHarness, type SimState } from './adapter.contract';
import { rupeesText } from './amounts';

const CLIENT_ID = 'TEST-contract-client';
const CLIENT_SECRET = 'cfsk_contract_secret';

const STATUS: Record<SimState, string> = {
  captured: 'SUCCESS', pending: 'PENDING', failed: 'FAILED', refunded: 'SUCCESS', strange: 'NEW_STATUS',
};

interface Call { method: string; url: string; headers: Record<string, string>; body?: unknown }

function harness(): ContractHarness & { calls: Call[] } {
  const orders = new Map<string, Record<string, unknown>>();
  const payments = new Map<string, Record<string, unknown>>();
  const calls: Call[] = [];
  let down = false;
  let n = 1_000_000;

  const reply = (status: number, json: unknown) => Promise.resolve({ status, json: () => Promise.resolve(json) });
  const notFound = (what: string) => reply(404, { message: `${what} not found`, code: `${what}_not_found`, type: 'invalid_request_error' });

  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    if (down) throw new TypeError('fetch failed');
    if (init.headers['x-client-secret'] !== CLIENT_SECRET || init.headers['x-api-version'] !== CASHFREE_API_VERSION) {
      return reply(401, { message: 'authentication Failed', code: 'request_failed', type: 'authentication_error' });
    }
    const path = url.replace('https://sandbox.cashfree.com/pg', '');
    if (init.method === 'POST' && path === '/orders') {
      const body = JSON.parse(init.body!);
      const order = {
        cf_order_id: String(n += 1), order_id: body.order_id, entity: 'order', order_currency: body.order_currency,
        order_amount: body.order_amount, order_status: 'ACTIVE', payment_session_id: `session_${body.order_id}`,
        customer_details: body.customer_details, order_tags: body.order_tags,
      };
      orders.set(order.order_id, order);
      return reply(200, order);
    }
    let m = /^\/orders\/([^/]+)$/.exec(path);
    if (m) return orders.has(m[1]) ? reply(200, orders.get(m[1])) : notFound('order');
    m = /^\/orders\/([^/]+)\/payments$/.exec(path);
    if (m) return orders.has(m[1]) ? reply(200, [...payments.values()].filter((p) => p.order_id === m![1])) : notFound('order');
    m = /^\/orders\/([^/]+)\/payments\/([^/]+)$/.exec(path);
    if (m) {
      const p = payments.get(m[2]);
      return p && p.order_id === m[1] ? reply(200, p) : notFound('payment');
    }
    return reply(404, { message: 'no route' });
  };

  const adapter = createCashfreeAdapter('cashfree', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, environment: 'sandbox' }, fetchImpl);
  const signed = (body: unknown) => {
    const raw = Buffer.from(JSON.stringify(body));
    const timestamp = String(1_785_401_067_911 + calls.length);
    const signature = crypto.createHmac('sha256', CLIENT_SECRET).update(timestamp + raw.toString('utf8')).digest('base64');
    return { raw, headers: { 'x-webhook-signature': signature, 'x-webhook-timestamp': timestamp } };
  };

  return {
    adapter,
    calls,
    customer: { id: 'b1a2c3d4-0000-4000-8000-000000000001', name: 'Asha Patil', phone: '+91 98220 55667', email: 'asha@example.test' },
    secrets: [CLIENT_SECRET],
    signsBrowserResult: false,
    unreported: ['refunded'],
    pay(orderId, opts = {}) {
      const order = orders.get(orderId)!;
      const id = String(n += 1);
      const state = opts.state ?? 'captured';
      payments.set(id, {
        cf_payment_id: id, order_id: orderId, entity: 'payment', is_captured: state === 'captured',
        order_amount: order.order_amount, order_currency: order.order_currency,
        payment_amount: opts.amountPaise === undefined ? order.order_amount : Number(rupeesText(opts.amountPaise)),
        payment_currency: opts.currency ?? order.order_currency, payment_status: STATUS[state], payment_group: 'upi',
        payment_time: '2026-12-03T10:20:12+05:30', bank_reference: '1234567890',
      });
      return id;
    },
    settle(paymentId, state) {
      const p = payments.get(paymentId)!;
      p.payment_status = STATUS[state];
      p.is_captured = state === 'captured';
    },
    webhook(paymentId) {
      const p = payments.get(paymentId)!;
      const type = p.payment_status === 'SUCCESS' ? 'PAYMENT_SUCCESS_WEBHOOK' : 'PAYMENT_FAILED_WEBHOOK';
      return signed({
        data: {
          order: { order_id: p.order_id, order_amount: p.order_amount, order_currency: p.order_currency, order_tags: null },
          // Some samples send cf_payment_id as a number.
          payment: {
            cf_payment_id: Number(p.cf_payment_id), payment_status: p.payment_status, payment_amount: p.payment_amount,
            payment_currency: p.payment_currency, payment_group: 'upi', payment_time: p.payment_time,
          },
          customer_details: { customer_name: null, customer_id: 'b1', customer_email: null, customer_phone: '9822055667' },
        },
        event_time: '2026-12-03T10:20:15+05:30',
        type,
      });
    },
    otherEvent() {
      return signed({ data: { charges: {} }, event_time: '2026-12-03T10:20:15+05:30', type: 'PAYMENT_CHARGES_WEBHOOK' });
    },
    browserResult(orderId) {
      return { order_id: orderId };
    },
    goDown() { down = true; },
  };
}

runAdapterContract('Cashfree', harness);

describe('Cashfree specifics', () => {
  it('sends rupees as exact decimals, our reference as the order id, and a UUID idempotency key', async () => {
    const h = harness();
    const ourRef = '0123456789abcdef0123456789abcdef';
    const result = await h.adapter.createCheckout({
      ourRef, amountPaise: 1015n, currency: 'INR', customer: h.customer, tags: { retailPaymentId: 'r-1' },
    });
    const sent = h.calls.at(-1)!;
    expect(sent.headers['x-idempotency-key']).toBe('01234567-89ab-cdef-0123-456789abcdef');
    expect(sent.body).toMatchObject({
      order_id: ourRef, order_amount: 10.15, order_currency: 'INR', order_tags: { retailPaymentId: 'r-1' },
      customer_details: { customer_id: 'b1a2c3d4000040008000000000000001', customer_phone: '9822055667' },
    });
    expect(result).toEqual({
      providerOrderId: ourRef,
      checkout: { type: 'cashfree', data: { paymentSessionId: `session_${ourRef}`, orderId: ourRef, mode: 'sandbox' } },
    });
  });

  it('reads a phone however it was typed, and refuses one it cannot', () => {
    for (const typed of ['9822055667', '+91 98220 55667', '098220-55667', '919822055667']) {
      expect(cashfreePhone(typed)).toBe('9822055667');
    }
    for (const typed of [null, '', '12345', '5822055667', '+1 415 555 0100']) {
      expect(cashfreePhone(typed)).toBeNull();
    }
  });

  it('holds a SUCCESS that is not captured yet as pending, and reads a numeric payment id', () => {
    const h = harness();
    const raw = Buffer.from(JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: 'abc_123' },
        payment: { cf_payment_id: 5114915111, payment_status: 'SUCCESS', is_captured: false, payment_amount: 170.0, payment_currency: 'INR' },
      },
    }));
    const timestamp = '1785401067911';
    const sig = crypto.createHmac('sha256', CLIENT_SECRET).update(timestamp + raw.toString('utf8')).digest('base64');
    const event = h.adapter.readWebhook(raw, (name) => ({ 'x-webhook-signature': sig, 'x-webhook-timestamp': timestamp } as Record<string, string>)[name]);
    expect(event).toMatchObject({
      kind: 'PAYMENT',
      payment: { id: '5114915111', providerOrderId: 'abc_123', state: 'PENDING', amountPaise: 17_000n },
    });
  });

  it('refuses a webhook signed with a dot between timestamp and body', () => {
    const h = harness();
    const raw = Buffer.from(JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} }));
    const timestamp = '1785401067911';
    const dotted = crypto.createHmac('sha256', CLIENT_SECRET).update(`${timestamp}.${raw.toString('utf8')}`).digest('base64');
    expect(() => h.adapter.readWebhook(raw, (name) => ({ 'x-webhook-signature': dotted, 'x-webhook-timestamp': timestamp } as Record<string, string>)[name]))
      .toThrow(expect.objectContaining({ statusCode: 400 }));
  });

  it('never sends a path built from an order id it would not accept', async () => {
    const h = harness();
    expect(await h.adapter.findCheckout('../../orders')).toBeNull();
    expect(h.calls).toHaveLength(0);
  });
});
