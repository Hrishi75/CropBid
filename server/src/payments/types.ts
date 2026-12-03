// =============================================================================
// The payment adapter: what CropBid asks of a payment provider
// =============================================================================
// One provider takes new payments at a time (CLAUDE.md §6, and
// docs/payments-system-design.md). This interface is what lets a developer swap
// it without touching deals, baskets, top-ups or refunds: everything outside
// src/payments talks to a PaymentAdapter and never to a provider's library.
//
// Kept small on purpose. Something is added here when CropBid needs it, not
// because a provider offers it. Refunds, record lists and payouts are later
// steps of the design and are not here yet.
//
// Every amount is whole paise in a bigint. The adapter alone converts to and
// from the provider's own format, statuses, signatures and ids.
// =============================================================================

/**
 * What CropBid makes of a provider's payment status.
 *
 * - CAPTURED: the money is ours.
 * - PENDING: not final yet; may still be captured.
 * - NOT_PAID: this try was not paid. The checkout may still be payable, and a
 *   bank can confirm late, so it never closes anything.
 * - REFUNDED: it was captured and the provider has refunded it.
 * - UNRESOLVED: a status this adapter does not know. Never read as paid or as
 *   failed: the caller treats it as still being checked.
 */
export type PaymentState = 'CAPTURED' | 'PENDING' | 'NOT_PAID' | 'REFUNDED' | 'UNRESOLVED';

/** One payment as the provider reports it, in CropBid's terms. */
export interface ProviderPayment {
  /** The account name this came through (see index.ts). */
  account: string;
  /** The provider's payment id. Unique per account. */
  id: string;
  /** The provider's order (checkout) id, when the payment has one. */
  providerOrderId: string | null;
  state: PaymentState;
  /** The provider's own word for it, kept for the record and for alerts. */
  providerStatus: string;
  amountPaise: bigint;
  /** Upper case, e.g. INR. */
  currency: string;
}

/** Who is paying. Only what a provider requires is sent. */
export interface CheckoutCustomer {
  id: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface CheckoutRequest {
  /**
   * Our reference for this checkout: 32 hex characters, new on every try.
   * Providers refuse a reference they have seen, so it is never reused.
   */
  ourRef: string;
  amountPaise: bigint;
  currency: string;
  customer: CheckoutCustomer;
  /**
   * Short labels saved on the provider's order and read back by findCheckout,
   * e.g. which wallet a top-up is for. Never personal data, never a secret.
   */
  tags: Record<string, string>;
}

export interface CheckoutResult {
  providerOrderId: string;
  /**
   * What the website or app needs to open this provider's checkout. `type`
   * picks the checkout code; `data` never holds a secret.
   */
  checkout: { type: string; data: Record<string, string> };
}

/** A checkout as the provider holds it. */
export interface CheckoutLookup {
  providerOrderId: string;
  amountPaise: bigint;
  currency: string;
  tags: Record<string, string>;
}

/** What a browser came back with after checkout, once its signature (if any) is checked. */
export interface BrowserResult {
  providerOrderId: string;
  /** Null when the provider sends only the order back; ask getPayments then. */
  paymentId: string | null;
}

export type VerifiedEvent =
  | { kind: 'PAYMENT'; eventKey: string; payment: ProviderPayment }
  | { kind: 'IGNORED'; eventKey: string; type: string };

export interface PaymentFeatures {
  /** The customer details this provider refuses a checkout without. */
  requiredCustomerFields: readonly ('name' | 'phone' | 'email')[];
}

export interface PaymentAdapter {
  /** The merchant account, saved on every payment it takes. */
  readonly account: string;
  readonly features: PaymentFeatures;

  /** Open a checkout. Throws ApiError 503 when the provider cannot be reached. */
  createCheckout(request: CheckoutRequest): Promise<CheckoutResult>;

  /**
   * What the website or app needs to open an order already created, so a
   * buyer who closed the checkout and pressed Pay again gets the same order
   * back rather than a second one they could also pay.
   */
  reopenCheckout(providerOrderId: string): Promise<CheckoutResult['checkout']>;

  /** Null only when the provider says there is no such order. Anything else throws 503. */
  findCheckout(providerOrderId: string): Promise<CheckoutLookup | null>;

  /** One payment of one order. Throws ApiError 503 when it cannot be read. */
  getPayment(providerOrderId: string, paymentId: string): Promise<ProviderPayment>;

  /** Every payment tried against one order, captured or not. */
  getPayments(providerOrderId: string): Promise<ProviderPayment[]>;

  /**
   * Check what the browser sent back. Null when it is not genuine. Never proof
   * of payment: the caller always asks getPayment before marking anything paid.
   */
  readBrowserResult(fields: Record<string, unknown>): BrowserResult | null;

  /**
   * Check a webhook's signature against the raw bytes received. Throws ApiError
   * 400 when it is not genuine.
   */
  readWebhook(raw: Buffer, header: (name: string) => string | undefined): VerifiedEvent;
}
