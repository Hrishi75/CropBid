// =============================================================================
// Razorpay adapter
// =============================================================================
// The only server code that knows Razorpay's API: its SDK, its integer paise,
// its statuses, its order notes and its two signatures (the checkout handshake
// and the webhook). Everything here was moved out of payment.service and
// wallet.service unchanged in behaviour.
//
// Status mapping (docs/payments-system-design.md §5, confirm in the sandbox):
//   created, authorized  PENDING    authorized money can still go back
//   captured             CAPTURED
//   refunded             REFUNDED
//   failed               NOT_PAID   a bank can still confirm it late
//   anything else        UNRESOLVED
// =============================================================================

import crypto from 'crypto';
import Razorpay from 'razorpay';
import { ApiError } from '../utils/ApiError';
import { signatureMatches } from '../utils/signature';
import { paiseFromSubunits, paiseNumber } from './amounts';
import type {
  BrowserResult, CheckoutLookup, CheckoutRequest, CheckoutResult, PaymentAdapter, PaymentState, ProviderPayment,
  VerifiedEvent,
} from './types';

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

/** The parts of the Razorpay SDK this adapter uses, so tests can pass recorded replies. */
export interface RazorpayClient {
  orders: {
    create(params: Record<string, unknown>): Promise<unknown>;
    fetch(orderId: string): Promise<unknown>;
    fetchPayments?(orderId: string): Promise<unknown>;
  };
  payments: { fetch(paymentId: string): Promise<unknown> };
}

const STATES: Record<string, PaymentState> = {
  created: 'PENDING',
  authorized: 'PENDING',
  captured: 'CAPTURED',
  refunded: 'REFUNDED',
  failed: 'NOT_PAID',
};

function statusCode(err: unknown): number | undefined {
  return (err as { statusCode?: number } | null)?.statusCode;
}

function unreachable(what: string, err: unknown): ApiError {
  console.error(`Razorpay: could not ${what}:`, statusCode(err) ?? 'no response');
  return new ApiError(503, 'The payment provider could not be reached. Please try again in a moment.');
}

export function createRazorpayAdapter(account: string, cfg: RazorpayConfig, client?: RazorpayClient): PaymentAdapter {
  const rzp: RazorpayClient = client
    ?? (new Razorpay({ key_id: cfg.keyId, key_secret: cfg.keySecret }) as unknown as RazorpayClient);

  /** A payment entity in CropBid's terms. Refuses one with a part missing. */
  function readPayment(raw: unknown): ProviderPayment {
    const p = raw as { id?: unknown; order_id?: unknown; amount?: unknown; currency?: unknown; status?: unknown } | null;
    if (typeof p?.id !== 'string' || p.id === '' || typeof p.currency !== 'string' || p.currency === '') {
      throw new ApiError(400, 'Payment details from the provider are incomplete');
    }
    const providerStatus = typeof p.status === 'string' ? p.status : '';
    return {
      account,
      id: p.id,
      providerOrderId: typeof p.order_id === 'string' && p.order_id !== '' ? p.order_id : null,
      state: STATES[providerStatus] ?? 'UNRESOLVED',
      providerStatus,
      amountPaise: paiseFromSubunits(p.amount),
      currency: p.currency.toUpperCase(),
    };
  }

  function tagsOf(notes: unknown): Record<string, string> {
    const tags: Record<string, string> = {};
    if (notes && typeof notes === 'object' && !Array.isArray(notes)) {
      for (const [k, v] of Object.entries(notes)) {
        if (typeof v === 'string' || typeof v === 'number') tags[k] = String(v);
      }
    }
    return tags;
  }

  return {
    account,
    features: { requiredCustomerFields: [] },

    async createCheckout(request: CheckoutRequest): Promise<CheckoutResult> {
      let order: { id?: unknown };
      try {
        order = await rzp.orders.create({
          amount: paiseNumber(request.amountPaise),
          currency: request.currency,
          // Razorpay refuses a receipt it has seen (limit 40 characters), so a
          // new one every try. The notes say what the order is for.
          receipt: request.ourRef,
          notes: request.tags,
        }) as { id?: unknown };
      } catch (err) {
        throw unreachable('create an order', err);
      }
      if (typeof order?.id !== 'string' || order.id === '') {
        throw new ApiError(503, 'The payment provider could not be reached. Please try again in a moment.');
      }
      return {
        providerOrderId: order.id,
        // The key id is public: Checkout is opened with it in the browser.
        checkout: { type: 'razorpay', data: { keyId: cfg.keyId, orderId: order.id } },
      };
    },

    async reopenCheckout(providerOrderId: string) {
      return { type: 'razorpay', data: { keyId: cfg.keyId, orderId: providerOrderId } };
    },

    async findCheckout(providerOrderId: string): Promise<CheckoutLookup | null> {
      let order: { id?: unknown; amount?: unknown; currency?: unknown; notes?: unknown };
      try {
        order = await rzp.orders.fetch(providerOrderId) as typeof order;
      } catch (err) {
        const code = statusCode(err);
        if (code === 400 || code === 404) return null;
        throw unreachable('read an order', err);
      }
      return {
        providerOrderId,
        amountPaise: paiseFromSubunits(order.amount),
        currency: typeof order.currency === 'string' ? order.currency.toUpperCase() : '',
        tags: tagsOf(order.notes),
      };
    },

    async getPayment(providerOrderId: string, paymentId: string): Promise<ProviderPayment> {
      let raw: unknown;
      try {
        raw = await rzp.payments.fetch(paymentId);
      } catch (err) {
        throw unreachable(`check payment ${paymentId}`, err);
      }
      const payment = readPayment(raw);
      if (payment.providerOrderId !== providerOrderId) {
        throw new ApiError(400, 'This payment belongs to a different order');
      }
      return payment;
    },

    async getPayments(providerOrderId: string): Promise<ProviderPayment[]> {
      if (!rzp.orders.fetchPayments) throw new Error('This Razorpay client cannot list payments');
      let raw: { items?: unknown };
      try {
        raw = await rzp.orders.fetchPayments(providerOrderId) as typeof raw;
      } catch (err) {
        throw unreachable(`list payments for ${providerOrderId}`, err);
      }
      return (Array.isArray(raw?.items) ? raw.items : []).map(readPayment);
    },

    // Razorpay signs the handshake as HMAC_SHA256(order_id + "|" + payment_id, key secret).
    readBrowserResult(fields: Record<string, unknown>): BrowserResult | null {
      const orderId = fields.razorpay_order_id;
      const paymentId = fields.razorpay_payment_id;
      const signature = fields.razorpay_signature;
      if (typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') return null;
      if (!orderId || !paymentId) return null;
      const expected = crypto.createHmac('sha256', cfg.keySecret).update(`${orderId}|${paymentId}`).digest('hex');
      // Constant-time, and safe on a signature of the wrong byte length.
      return signatureMatches(expected, signature) ? { providerOrderId: orderId, paymentId } : null;
    },

    // Razorpay signs the raw body with the webhook secret, hex.
    readWebhook(raw: Buffer, header: (name: string) => string | undefined): VerifiedEvent {
      if (!cfg.webhookSecret) throw new ApiError(503, 'Webhook secret not configured');
      const signature = header('x-razorpay-signature');
      if (!signature) throw new ApiError(400, 'Missing webhook signature');
      const expected = crypto.createHmac('sha256', cfg.webhookSecret).update(raw).digest('hex');
      if (!signatureMatches(expected, signature)) throw new ApiError(400, 'Invalid webhook signature');

      let event: { event?: unknown; payload?: { payment?: { entity?: unknown } } };
      try {
        event = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new ApiError(400, 'Webhook body is not JSON');
      }
      const type = typeof event?.event === 'string' ? event.event : '';
      const entity = event?.payload?.payment?.entity;
      const paymentId = (entity as { id?: unknown } | undefined)?.id;
      const eventKey = header('x-razorpay-event-id')
        ?? `${type}:${typeof paymentId === 'string' ? paymentId : ''}`;

      // Successful captures only. The body is signed, so the amount and currency
      // on it are Razorpay's own.
      if (type === 'payment.captured' || type === 'order.paid') {
        return { kind: 'PAYMENT', eventKey, payment: readPayment(entity) };
      }
      return { kind: 'IGNORED', eventKey, type };
    },
  };
}
