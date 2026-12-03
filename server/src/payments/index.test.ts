// Which account takes new payments. One at a time: the other provider's keys
// never turn it on, nothing falls back to it, and a typo stops the boot.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { config } = vi.hoisted(() => ({
  config: {
    paymentAccount: '',
    razorpay: { keyId: '', keySecret: '', webhookSecret: '' },
    cashfree: { clientId: '', clientSecret: '', environment: 'sandbox' as const },
  },
}));
vi.mock('../config', () => ({ config }));

import {
  activePayments, assertPaymentAccountValid, legacyCheckoutPayments, newCheckoutRef, paymentsFor, resetPaymentAdaptersForTests,
} from './index';

const RZP = { keyId: 'rzp_test_x', keySecret: 'k', webhookSecret: 'w' };
const CF = { clientId: 'TEST-x', clientSecret: 's', environment: 'sandbox' as const };

beforeEach(() => {
  resetPaymentAdaptersForTests();
  config.paymentAccount = '';
  config.razorpay = { keyId: '', keySecret: '', webhookSecret: '' };
  config.cashfree = { clientId: '', clientSecret: '', environment: 'sandbox' };
});

describe('choosing the account for new payments', () => {
  it('takes none when PAYMENT_ACCOUNT is blank, even with both providers keyed', () => {
    config.razorpay = RZP;
    config.cashfree = CF;
    expect(() => activePayments()).toThrow(expect.objectContaining({ statusCode: 503 }));
  });

  it('uses only the account named, never the other one', () => {
    config.razorpay = RZP;
    config.cashfree = CF;
    config.paymentAccount = 'cashfree';
    expect(activePayments().account).toBe('cashfree');
    config.paymentAccount = 'razorpay';
    resetPaymentAdaptersForTests();
    expect(activePayments().account).toBe('razorpay');
  });

  it('answers 503 when the named account has no keys, and does not fall back', () => {
    config.razorpay = RZP;
    config.paymentAccount = 'cashfree';
    expect(() => activePayments()).toThrow(expect.objectContaining({ statusCode: 503 }));
  });

  it('opens the old checkout only for the account its columns belong to', () => {
    config.razorpay = RZP;
    config.cashfree = CF;
    config.paymentAccount = 'cashfree';
    expect(() => legacyCheckoutPayments()).toThrow(expect.objectContaining({ statusCode: 503, code: 'CHECKOUT_UNAVAILABLE' }));
    config.paymentAccount = 'razorpay';
    expect(legacyCheckoutPayments().account).toBe('razorpay');
  });

  it('still reaches an old account for payments it already took', () => {
    config.razorpay = RZP;
    config.cashfree = CF;
    config.paymentAccount = 'cashfree';
    expect(paymentsFor('razorpay').account).toBe('razorpay');
  });

  it('refuses an account it does not know', () => {
    expect(() => paymentsFor('stripe')).toThrow(expect.objectContaining({ statusCode: 503 }));
    expect(() => paymentsFor('__proto__')).toThrow(expect.objectContaining({ statusCode: 503 }));
  });
});

describe('the boot check', () => {
  it('stops the API on an unknown PAYMENT_ACCOUNT', () => {
    config.paymentAccount = 'razorpay-live';
    expect(() => assertPaymentAccountValid()).toThrow(/not a payment account/);
  });

  it('only warns when it is blank or its keys are missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => assertPaymentAccountValid()).not.toThrow();
    config.paymentAccount = 'cashfree';
    expect(() => assertPaymentAccountValid()).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

it('makes a fresh 32-character reference every time', () => {
  const a = newCheckoutRef();
  expect(a).toMatch(/^[0-9a-f]{32}$/);
  expect(newCheckoutRef()).not.toBe(a);
});
