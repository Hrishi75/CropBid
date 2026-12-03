// =============================================================================
// Fake adapter: tests only
// =============================================================================
// A provider that is deliberately unlike both real ones: it keeps rupees as
// decimal text, has its own status words ("ok", "wait", "no", "back"), and
// signs nothing the browser sends. If business code only works with Razorpay's
// or Cashfree's quirks, running it against this one shows where.
//
// Never registered in index.ts. Tests build it directly.
// =============================================================================

import crypto, { randomUUID } from 'crypto';
import { ApiError } from '../utils/ApiError';
import { signatureMatches } from '../utils/signature';
import { paiseFromRupees, rupeesText } from './amounts';
import type {
  BrowserResult, CheckoutLookup, CheckoutRequest, CheckoutResult, PaymentAdapter, PaymentState, ProviderPayment,
  VerifiedEvent,
} from './types';

const STATES: Record<string, PaymentState> = { ok: 'CAPTURED', wait: 'PENDING', no: 'NOT_PAID', back: 'REFUNDED' };

interface FakeOrder { id: string; rupees: string; currency: string; tags: Record<string, string> }
interface FakePayment { ref: string; order: string; rupees: string; currency: string; word: string }

export interface FakeProvider extends PaymentAdapter {
  /** Test hook: a payment the provider now holds. */
  pay(orderId: string, opts: { rupees?: string; word?: string; currency?: string }): string;
  /** Test hook: move a payment the provider holds to another status word. */
  settle(paymentRef: string, word: string): void;
  /** Test hook: a webhook as this provider would send it. */
  webhook(paymentRef: string, opts?: { secret?: string }): { raw: Buffer; headers: Record<string, string> };
  /** Test hook: make every call fail as if the provider were down. */
  down: boolean;
}

export function createFakeAdapter(account = 'fake', secret = 'fake-secret'): FakeProvider {
  const orders = new Map<string, FakeOrder>();
  const payments = new Map<string, FakePayment>();

  function up() {
    if (fake.down) throw new ApiError(503, 'The payment provider could not be reached. Please try again in a moment.');
  }

  function read(p: FakePayment): ProviderPayment {
    return {
      account,
      id: p.ref,
      providerOrderId: p.order,
      state: STATES[p.word] ?? 'UNRESOLVED',
      providerStatus: p.word,
      amountPaise: paiseFromRupees(p.rupees),
      currency: p.currency,
    };
  }

  const fake: FakeProvider = {
    account,
    features: { requiredCustomerFields: ['email'] },
    down: false,

    async createCheckout(request: CheckoutRequest): Promise<CheckoutResult> {
      up();
      if (!request.customer.email) throw new ApiError(409, 'Add your email before paying.', 'EMAIL_REQUIRED');
      const id = `F-${request.ourRef}`;
      orders.set(id, { id, rupees: rupeesText(request.amountPaise), currency: request.currency, tags: { ...request.tags } });
      return { providerOrderId: id, checkout: { type: 'fake', data: { ticket: id } } };
    },

    async reopenCheckout(providerOrderId: string) {
      up();
      if (!orders.has(providerOrderId)) throw new ApiError(503, 'No such order');
      return { type: 'fake', data: { ticket: providerOrderId } };
    },

    async findCheckout(providerOrderId: string): Promise<CheckoutLookup | null> {
      up();
      const o = orders.get(providerOrderId);
      return o ? { providerOrderId, amountPaise: paiseFromRupees(o.rupees), currency: o.currency, tags: { ...o.tags } } : null;
    },

    async getPayment(providerOrderId: string, paymentId: string): Promise<ProviderPayment> {
      up();
      const p = payments.get(paymentId);
      if (!p || p.order !== providerOrderId) throw new ApiError(400, 'This payment belongs to a different order');
      return read(p);
    },

    async getPayments(providerOrderId: string): Promise<ProviderPayment[]> {
      up();
      return [...payments.values()].filter((p) => p.order === providerOrderId).map(read);
    },

    readBrowserResult(fields: Record<string, unknown>): BrowserResult | null {
      return typeof fields.ticket === 'string' && orders.has(fields.ticket)
        ? { providerOrderId: fields.ticket, paymentId: null }
        : null;
    },

    readWebhook(raw: Buffer, header: (name: string) => string | undefined): VerifiedEvent {
      const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
      if (!signatureMatches(expected, header('x-fake-sig'))) throw new ApiError(400, 'Invalid webhook signature');
      const body = JSON.parse(raw.toString('utf8')) as { what: string; payment: FakePayment };
      if (body.what !== 'money') return { kind: 'IGNORED', eventKey: `${body.what}`, type: body.what };
      return { kind: 'PAYMENT', eventKey: `${body.payment.ref}:${body.payment.word}`, payment: read(body.payment) };
    },

    settle(paymentRef, word) {
      const p = payments.get(paymentRef);
      if (!p) throw new Error(`No fake payment ${paymentRef}`);
      p.word = word;
    },

    pay(orderId, opts) {
      const order = orders.get(orderId);
      if (!order) throw new Error(`No fake order ${orderId}`);
      const ref = `fp_${randomUUID()}`;
      payments.set(ref, {
        ref, order: orderId, rupees: opts.rupees ?? order.rupees, currency: opts.currency ?? order.currency, word: opts.word ?? 'ok',
      });
      return ref;
    },

    webhook(paymentRef, opts = {}) {
      const payment = payments.get(paymentRef);
      if (!payment) throw new Error(`No fake payment ${paymentRef}`);
      const raw = Buffer.from(JSON.stringify({ what: 'money', payment }));
      const sig = crypto.createHmac('sha256', opts.secret ?? secret).update(raw).digest('hex');
      return { raw, headers: { 'x-fake-sig': sig } };
    },
  };
  return fake;
}
