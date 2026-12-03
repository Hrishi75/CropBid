// =============================================================================
// Which payment account takes new payments
// =============================================================================
// ONE PROVIDER AT A TIME (the user's call, 2026-12-01). Both adapters exist so
// a developer can change provider without touching business code, but only
// the account PAYMENT_ACCOUNT names takes new payments. Adding the other
// provider's keys does not turn it on, and nothing ever falls back to it.
// Buyers and admins never choose; there is no routing and no backup.
//
// Account names, not provider names, because a second Razorpay account would
// have the same problem as a second provider: a refund must go back through
// the account that took the money. Every capture saves its account name. Never
// reuse a name for a different merchant account; a new one gets a new name.
//
// Rules for the rest of the server:
// - activePayments() is for NEW payments only.
// - paymentsFor(account) is for everything about a payment already taken:
//   checks, webhooks, later refunds. Never the active account by default.
// - Nothing outside src/payments imports a provider's library (a test fails).
// =============================================================================

import { randomUUID } from 'crypto';
import { config } from '../config';
import { ApiError } from '../utils/ApiError';
import { createCashfreeAdapter } from './cashfree.adapter';
import { createRazorpayAdapter } from './razorpay.adapter';
import type { PaymentAdapter } from './types';

export type { PaymentAdapter, ProviderPayment, PaymentState, VerifiedEvent, CheckoutResult } from './types';

/**
 * The Razorpay account CropBid has used since payments were built. Its ids are
 * what the old `razorpay*` columns hold, and what old app builds send back, so
 * those columns and endpoints belong to this account and to no other.
 */
export const LEGACY_ACCOUNT = 'razorpay';

interface AccountSetup {
  configured(): boolean;
  create(): PaymentAdapter;
}

const ACCOUNTS: Record<string, AccountSetup> = {
  razorpay: {
    configured: () => !!(config.razorpay.keyId && config.razorpay.keySecret),
    create: () => createRazorpayAdapter('razorpay', config.razorpay),
  },
  cashfree: {
    configured: () => !!(config.cashfree?.clientId && config.cashfree?.clientSecret),
    create: () => createCashfreeAdapter('cashfree', config.cashfree),
  },
};

const built = new Map<string, PaymentAdapter>();

export function isKnownAccount(account: string): boolean {
  return Object.prototype.hasOwnProperty.call(ACCOUNTS, account);
}

/**
 * The adapter for an account a payment already went through. 503 when its keys
 * are missing, so a webhook is retried by the provider rather than dropped.
 */
export function paymentsFor(account: string): PaymentAdapter {
  const setup = isKnownAccount(account) ? ACCOUNTS[account] : undefined;
  if (!setup) throw new ApiError(503, 'This payment account is not available');
  if (!setup.configured()) {
    throw new ApiError(503, `Payments are not configured for the ${account} account`);
  }
  let adapter = built.get(account);
  if (!adapter) {
    adapter = setup.create();
    built.set(account, adapter);
  }
  return adapter;
}

/** The adapter for new payments. 503 when none is chosen or its keys are missing. */
export function activePayments(): PaymentAdapter {
  const account = config.paymentAccount;
  if (!account) throw new ApiError(503, 'Payments are not configured (PAYMENT_ACCOUNT is not set)');
  return paymentsFor(account);
}

/**
 * New payments through the endpoints today's website and app use. They speak
 * Razorpay's checkout and store ids in the razorpay* columns, so they open
 * checkouts only while the active account is LEGACY_ACCOUNT: another account's
 * order id must never be stored there (design §5). Any other account waits for
 * the shared payment page (design step 3).
 */
export function legacyCheckoutPayments(): PaymentAdapter {
  const pay = activePayments();
  if (pay.account !== LEGACY_ACCOUNT) {
    throw new ApiError(503, 'Payments are paused while we move to a new payment page. Please try again later.', 'CHECKOUT_UNAVAILABLE');
  }
  return pay;
}

/** A new checkout reference: 32 hex characters. Providers refuse one they have seen. */
export function newCheckoutRef(): string {
  return randomUUID().replace(/-/g, '');
}

/**
 * Run at boot. An unknown PAYMENT_ACCOUNT stops the API, so a typo is found by
 * the deploy and not by the first buyer. A blank one, or missing keys, only
 * warns: the API runs and new payments answer 503.
 */
export function assertPaymentAccountValid(): void {
  const account = config.paymentAccount;
  if (!account) {
    console.warn('PAYMENT_ACCOUNT is not set: new payments are off.');
    return;
  }
  if (!isKnownAccount(account)) {
    throw new Error(`PAYMENT_ACCOUNT "${account}" is not a payment account this API knows (${Object.keys(ACCOUNTS).join(', ')})`);
  }
  if (!ACCOUNTS[account].configured()) {
    console.warn(`PAYMENT_ACCOUNT is ${account} but its keys are missing: new payments are off.`);
  }
}

/** Tests only: forget adapters built from an earlier config. */
export function resetPaymentAdaptersForTests(): void {
  built.clear();
}
