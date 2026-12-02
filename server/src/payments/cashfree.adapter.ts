// =============================================================================
// Cashfree adapter (Payment Gateway, API version 2026-01-01)
// =============================================================================
// The only server code that knows Cashfree's API. Plain fetch, no SDK, so there
// is one less package to keep current.
//
// NOT YET TESTED AGAINST CASHFREE'S SANDBOX. It is written from Cashfree's API
// reference and checked against saved example replies (cashfree.adapter.test.ts),
// which proves it honours the interface, not that Cashfree agrees. Until it has
// passed a sandbox run, do not choose it in production (design §5).
//
// What differs from Razorpay, and where it is handled:
// - Amounts are rupees with two decimals, sent and read as exact decimal text.
// - We choose the order id (our 32-character reference), so the order id IS
//   ours and a retry is told apart by x-idempotency-key.
// - The customer's phone is required.
// - The browser comes back with the order id only and no signature, so the
//   server lists the order's payments to find out what happened.
// - Webhooks sign `timestamp + raw body` with the client secret, base64. The
//   docs show one example joining them with a dot; their code examples join
//   them with nothing. This follows the code examples. Confirm in the sandbox.
//
// Status mapping (design §5, confirm in the sandbox):
//   SUCCESS (is_captured not false)          CAPTURED
//   SUCCESS with is_captured false           PENDING   (pre-authorised only)
//   NOT_ATTEMPTED, PENDING, FLAGGED          PENDING
//   FAILED, USER_DROPPED, VOID, CANCELLED    NOT_PAID
//   anything else                            UNRESOLVED
// =============================================================================

import crypto from 'crypto';
import { ApiError } from '../utils/ApiError';
import { signatureMatches } from '../utils/signature';
import { paiseFromRupees, rupeesText } from './amounts';
import type {
  BrowserResult, CheckoutLookup, CheckoutRequest, CheckoutResult, PaymentAdapter, PaymentState, ProviderPayment,
  VerifiedEvent,
} from './types';

export const CASHFREE_API_VERSION = '2026-01-01';

export interface CashfreeConfig {
  clientId: string;
  clientSecret: string;
  environment: 'sandbox' | 'production';
}

export type FetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal;
}) => Promise<{ status: number; json(): Promise<unknown> }>;

const BASE_URL = {
  sandbox: 'https://sandbox.cashfree.com/pg',
  production: 'https://api.cashfree.com/pg',
} as const;

const STATES: Record<string, PaymentState> = {
  SUCCESS: 'CAPTURED',
  NOT_ATTEMPTED: 'PENDING',
  PENDING: 'PENDING',
  FLAGGED: 'PENDING',
  FAILED: 'NOT_PAID',
  USER_DROPPED: 'NOT_PAID',
  VOID: 'NOT_PAID',
  CANCELLED: 'NOT_PAID',
};

const PAYMENT_WEBHOOKS = new Set([
  'PAYMENT_SUCCESS_WEBHOOK',
  'PAYMENT_FAILED_WEBHOOK',
  'PAYMENT_USER_DROPPED_WEBHOOK',
]);

const UNREACHABLE = 'The payment provider could not be reached. Please try again in a moment.';

// Cashfree's order id: 3 to 45 letters, digits, underscores and hyphens.
const ORDER_ID = /^[A-Za-z0-9_-]{3,45}$/;

/** Our 32 hex characters as a UUID, which is the form x-idempotency-key takes. */
function idempotencyKey(ourRef: string): string {
  if (!/^[0-9a-f]{32}$/i.test(ourRef)) throw new Error('ourRef must be 32 hex characters');
  return `${ourRef.slice(0, 8)}-${ourRef.slice(8, 12)}-${ourRef.slice(12, 16)}-${ourRef.slice(16, 20)}-${ourRef.slice(20)}`;
}

/**
 * The ten digits Cashfree takes, from a number stored as typed ("+91 98220
 * 55667", "098220-55667"). The stored number itself is never changed.
 */
export function cashfreePhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('0') ? digits.slice(1)
      : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export function createCashfreeAdapter(account: string, cfg: CashfreeConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike): PaymentAdapter {
  const base = BASE_URL[cfg.environment];

  async function call(method: 'GET' | 'POST', path: string, body?: unknown, extra: Record<string, string> = {}) {
    let res: { status: number; json(): Promise<unknown> };
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-api-version': CASHFREE_API_VERSION,
          'x-client-id': cfg.clientId,
          'x-client-secret': cfg.clientSecret,
          ...extra,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      console.error(`Cashfree: no response to ${method} ${path.split('/').slice(0, 2).join('/')}`);
      throw new ApiError(503, UNREACHABLE);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  function fail(what: string, status: number, json: unknown): ApiError {
    // The code only: Cashfree's messages can quote what was sent, phone included.
    const code = (json as { code?: unknown } | null)?.code;
    console.error(`Cashfree: could not ${what}: ${status} ${typeof code === 'string' ? code : ''}`);
    return new ApiError(503, UNREACHABLE);
  }

  /** A payment entity in CropBid's terms. Refuses one with a part missing. */
  function readPayment(raw: unknown, orderId: string | null): ProviderPayment {
    const p = raw as {
      cf_payment_id?: unknown; order_id?: unknown; payment_status?: unknown; payment_amount?: unknown;
      payment_currency?: unknown; is_captured?: unknown;
    } | null;
    // A string in the payments API, a number in some webhook samples.
    const id = typeof p?.cf_payment_id === 'number' && Number.isSafeInteger(p.cf_payment_id)
      ? String(p.cf_payment_id)
      : p?.cf_payment_id;
    if (typeof id !== 'string' || id === '' || typeof p?.payment_currency !== 'string' || p.payment_currency === '') {
      throw new ApiError(400, 'Payment details from the provider are incomplete');
    }
    const providerStatus = typeof p.payment_status === 'string' ? p.payment_status : '';
    let state = STATES[providerStatus] ?? 'UNRESOLVED';
    if (state === 'CAPTURED' && p.is_captured === false) state = 'PENDING';
    const order = typeof p.order_id === 'string' && p.order_id !== '' ? p.order_id : orderId;
    return {
      account,
      id,
      providerOrderId: order,
      state,
      providerStatus,
      amountPaise: paiseFromRupees(p.payment_amount),
      currency: p.payment_currency.toUpperCase(),
    };
  }

  function orderPath(providerOrderId: string): string {
    if (!ORDER_ID.test(providerOrderId)) throw new ApiError(400, 'Not a payment order');
    return `/orders/${providerOrderId}`;
  }

  return {
    account,
    features: { requiredCustomerFields: ['phone'] },

    async createCheckout(request: CheckoutRequest): Promise<CheckoutResult> {
      const phone = cashfreePhone(request.customer.phone);
      if (!phone) {
        throw new ApiError(409, 'Add your mobile number before paying.', 'PHONE_REQUIRED');
      }
      const customerId = request.customer.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 50);
      const { status, json } = await call('POST', '/orders', {
        order_id: request.ourRef,
        // Exact decimal text read as a number: 10.15 goes out as 10.15.
        order_amount: Number(rupeesText(request.amountPaise)),
        order_currency: request.currency,
        customer_details: {
          customer_id: customerId,
          customer_phone: phone,
          ...(request.customer.name && request.customer.name.length >= 3 ? { customer_name: request.customer.name.slice(0, 100) } : {}),
          ...(request.customer.email ? { customer_email: request.customer.email.slice(0, 100) } : {}),
        },
        order_tags: request.tags,
      }, { 'x-idempotency-key': idempotencyKey(request.ourRef) });
      if (status < 200 || status >= 300) throw fail('create an order', status, json);
      const order = json as { order_id?: unknown; payment_session_id?: unknown } | null;
      if (order?.order_id !== request.ourRef || typeof order.payment_session_id !== 'string' || !order.payment_session_id) {
        throw fail('read the order it created', status, json);
      }
      return {
        providerOrderId: request.ourRef,
        // A payment session id opens Cashfree's checkout for this one order; it is not a key.
        checkout: {
          type: 'cashfree',
          data: { paymentSessionId: order.payment_session_id, orderId: request.ourRef, mode: cfg.environment },
        },
      };
    },

    async reopenCheckout(providerOrderId: string) {
      // The session id is on the order; it changes once the order expires.
      const { status, json } = await call('GET', orderPath(providerOrderId));
      const session = (json as { payment_session_id?: unknown } | null)?.payment_session_id;
      if (status < 200 || status >= 300 || typeof session !== 'string' || !session) {
        throw fail('reopen an order', status, json);
      }
      return { type: 'cashfree', data: { paymentSessionId: session, orderId: providerOrderId, mode: cfg.environment } };
    },

    async findCheckout(providerOrderId: string): Promise<CheckoutLookup | null> {
      if (!ORDER_ID.test(providerOrderId)) return null;
      const { status, json } = await call('GET', orderPath(providerOrderId));
      if (status === 404) return null;
      if (status < 200 || status >= 300) throw fail('read an order', status, json);
      const order = json as { order_amount?: unknown; order_currency?: unknown; order_tags?: unknown } | null;
      const tags: Record<string, string> = {};
      if (order?.order_tags && typeof order.order_tags === 'object') {
        for (const [k, v] of Object.entries(order.order_tags)) if (typeof v === 'string') tags[k] = v;
      }
      return {
        providerOrderId,
        amountPaise: paiseFromRupees(order?.order_amount),
        currency: typeof order?.order_currency === 'string' ? order.order_currency.toUpperCase() : '',
        tags,
      };
    },

    async getPayment(providerOrderId: string, paymentId: string): Promise<ProviderPayment> {
      if (!/^\d{1,30}$/.test(paymentId)) throw new ApiError(400, 'This payment belongs to a different order');
      const { status, json } = await call('GET', `${orderPath(providerOrderId)}/payments/${paymentId}`);
      if (status === 404) throw new ApiError(400, 'This payment belongs to a different order');
      if (status < 200 || status >= 300) throw fail(`check payment ${paymentId}`, status, json);
      const payment = readPayment(json, providerOrderId);
      if (payment.providerOrderId !== providerOrderId) {
        throw new ApiError(400, 'This payment belongs to a different order');
      }
      return payment;
    },

    async getPayments(providerOrderId: string): Promise<ProviderPayment[]> {
      const { status, json } = await call('GET', `${orderPath(providerOrderId)}/payments`);
      if (status === 404) return [];
      if (status < 200 || status >= 300) throw fail(`list payments for ${providerOrderId}`, status, json);
      return (Array.isArray(json) ? json : []).map((p) => readPayment(p, providerOrderId));
    },

    // Cashfree sends the shopper back with the order id and nothing signed.
    readBrowserResult(fields: Record<string, unknown>): BrowserResult | null {
      const orderId = fields.order_id;
      if (typeof orderId !== 'string' || !ORDER_ID.test(orderId)) return null;
      return { providerOrderId: orderId, paymentId: null };
    },

    readWebhook(raw: Buffer, header: (name: string) => string | undefined): VerifiedEvent {
      if (!cfg.clientSecret) throw new ApiError(503, 'Webhook secret not configured');
      const signature = header('x-webhook-signature');
      const timestamp = header('x-webhook-timestamp');
      if (!signature || !timestamp) throw new ApiError(400, 'Missing webhook signature');
      const expected = crypto.createHmac('sha256', cfg.clientSecret)
        .update(Buffer.concat([Buffer.from(timestamp, 'utf8'), raw]))
        .digest('base64');
      if (!signatureMatches(expected, signature)) throw new ApiError(400, 'Invalid webhook signature');

      let event: { type?: unknown; data?: { order?: { order_id?: unknown }; payment?: unknown } };
      try {
        event = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new ApiError(400, 'Webhook body is not JSON');
      }
      const type = typeof event?.type === 'string' ? event.type : '';
      if (!PAYMENT_WEBHOOKS.has(type)) {
        return { kind: 'IGNORED', eventKey: `${type}:${timestamp}`, type };
      }
      const orderId = typeof event.data?.order?.order_id === 'string' ? event.data.order.order_id : null;
      const payment = readPayment(event.data?.payment, orderId);
      // Not the payment id alone: a later status for the same payment must not
      // read as a repeat of the first.
      return { kind: 'PAYMENT', eventKey: `${type}:${payment.id}:${payment.providerStatus}`, payment };
    },
  };
}
