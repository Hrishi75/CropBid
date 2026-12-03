// =============================================================================
// The adapter contract: what every payment adapter must do
// =============================================================================
// Each adapter's test file runs these same checks against a stand-in for its
// provider that answers in that provider's own format. If a check needs a
// different answer for one adapter, the interface is wrong, not the check.
//
// This proves an adapter honours the interface. It does not prove the provider
// agrees: that is the sandbox run each adapter needs before it is chosen.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { ApiError } from '../utils/ApiError';
import type { CheckoutCustomer, PaymentAdapter } from './types';

export type SimState = 'captured' | 'pending' | 'failed' | 'refunded' | 'strange';

export interface ContractHarness {
  adapter: PaymentAdapter;
  /** A customer with every detail this provider could ask for. */
  customer: CheckoutCustomer;
  /** Values that must never appear in what the browser is given. */
  secrets: string[];
  /** The provider now holds a payment against this order. Returns its id. */
  pay(providerOrderId: string, opts?: { state?: SimState; amountPaise?: bigint; currency?: string }): string;
  /** The provider moves a payment it already holds to another state. */
  settle(paymentId: string, state: SimState): void;
  /** A webhook for that payment, signed as the provider would sign it. */
  webhook(paymentId: string): { raw: Buffer; headers: Record<string, string> };
  /** A signed webhook about something other than a payment. */
  otherEvent(): { raw: Buffer; headers: Record<string, string> };
  /** What the browser brings back after paying, as the provider sends it. */
  browserResult(providerOrderId: string, paymentId: string): Record<string, unknown>;
  /**
   * States this provider never puts on a payment. Cashfree keeps a refunded
   * payment at SUCCESS and reports the refund separately (design step 2).
   */
  unreported?: SimState[];
  /** True when the provider signs the browser result (so a forged one is refused). */
  signsBrowserResult: boolean;
  /** From now on the provider does not answer. */
  goDown(): void;
}

let refs = 0;
/** A fresh 32-hex reference, as the services make them. */
export function testRef(): string {
  refs += 1;
  return `${Date.now().toString(16).padStart(16, '0')}${refs.toString(16).padStart(16, '0')}`.slice(-32);
}

const headerOf = (headers: Record<string, string>) => (name: string) => headers[name.toLowerCase()];

export function runAdapterContract(name: string, make: () => ContractHarness) {
  describe(`${name}: the payment adapter contract`, () => {
    async function open(h: ContractHarness, amountPaise = 1015n, tags: Record<string, string> = { kind: 'test' }) {
      return h.adapter.createCheckout({ ourRef: testRef(), amountPaise, currency: 'INR', customer: h.customer, tags });
    }

    it('opens a checkout the browser can use, with no secret in it', async () => {
      const h = make();
      const result = await open(h);
      expect(result.providerOrderId).toEqual(expect.any(String));
      expect(result.checkout.type).toEqual(expect.any(String));
      for (const value of Object.values(result.checkout.data)) {
        expect(value).toEqual(expect.any(String));
        for (const secret of h.secrets) expect(value).not.toContain(secret);
      }
      const again = await h.adapter.reopenCheckout(result.providerOrderId);
      expect(again.type).toBe(result.checkout.type);
    });

    it('asks for the exact amount and keeps the tags, read back in paise', async () => {
      const h = make();
      for (const amountPaise of [1n, 1015n, 100n, 99_999_999_99n]) {
        const { providerOrderId } = await open(h, amountPaise, { walletId: 'w-1', kind: 'wallet_topup' });
        const found = await h.adapter.findCheckout(providerOrderId);
        expect(found).toMatchObject({ providerOrderId, amountPaise, currency: 'INR' });
        expect(found!.tags).toMatchObject({ walletId: 'w-1', kind: 'wallet_topup' });
      }
    });

    it('says there is no such order, rather than throwing, when the provider says so', async () => {
      const h = make();
      expect(await h.adapter.findCheckout('nosuchorder000000000000000000000')).toBeNull();
    });

    it('refuses a checkout missing a detail this provider requires, before asking it', async () => {
      const h = make();
      for (const field of h.adapter.features.requiredCustomerFields) {
        await expect(h.adapter.createCheckout({
          ourRef: testRef(), amountPaise: 1000n, currency: 'INR', customer: { ...h.customer, [field]: null }, tags: {},
        })).rejects.toMatchObject({ statusCode: 409 });
      }
    });

    it('reads a captured payment in paise, under its own account', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const id = h.pay(providerOrderId);
      expect(await h.adapter.getPayment(providerOrderId, id)).toEqual({
        account: h.adapter.account,
        id,
        providerOrderId,
        state: 'CAPTURED',
        providerStatus: expect.any(String),
        amountPaise: 1015n,
        currency: 'INR',
      });
    });

    it('never reads a payment that is not final, failed or unknown as captured', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const expected = { pending: 'PENDING', failed: 'NOT_PAID', refunded: 'REFUNDED', strange: 'UNRESOLVED' } as const;
      for (const [state, want] of Object.entries(expected)) {
        if (h.unreported?.includes(state as SimState)) continue;
        const id = h.pay(providerOrderId, { state: state as SimState });
        expect((await h.adapter.getPayment(providerOrderId, id)).state).toBe(want);
      }
    });

    it('reads the amount actually paid and its currency, not the amount asked', async () => {
      const h = make();
      const { providerOrderId } = await open(h, 50_000n);
      const id = h.pay(providerOrderId, { amountPaise: 49_999n, currency: 'usd' });
      expect(await h.adapter.getPayment(providerOrderId, id)).toMatchObject({ amountPaise: 49_999n, currency: 'USD' });
    });

    it('refuses a payment that belongs to another order', async () => {
      const h = make();
      const a = await open(h);
      const b = await open(h);
      const id = h.pay(a.providerOrderId);
      await expect(h.adapter.getPayment(b.providerOrderId, id)).rejects.toMatchObject({ statusCode: 400 });
    });

    it('lists every payment tried against an order', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const failed = h.pay(providerOrderId, { state: 'failed' });
      const paid = h.pay(providerOrderId);
      const listed = await h.adapter.getPayments(providerOrderId);
      expect(listed.map((p) => [p.id, p.state]).sort()).toEqual([[failed, 'NOT_PAID'], [paid, 'CAPTURED']].sort());
    });

    it('answers 503 when the provider does not answer, never a guess', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const id = h.pay(providerOrderId);
      h.goDown();
      const down = (p: Promise<unknown>) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.statusCode === 503);
      await down(open(h));
      await down(h.adapter.getPayment(providerOrderId, id));
      await down(h.adapter.getPayments(providerOrderId));
      await down(h.adapter.findCheckout(providerOrderId));
    });

    it('reads a genuine webhook for a payment', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const id = h.pay(providerOrderId);
      const { raw, headers } = h.webhook(id);
      const event = h.adapter.readWebhook(raw, headerOf(headers));
      expect(event.kind).toBe('PAYMENT');
      if (event.kind !== 'PAYMENT') return;
      expect(event.eventKey).toEqual(expect.any(String));
      expect(event.payment).toMatchObject({ account: h.adapter.account, id, providerOrderId, state: 'CAPTURED', amountPaise: 1015n, currency: 'INR' });
    });

    it('gives a later status of the same payment a different event key', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const id = h.pay(providerOrderId, { state: 'pending' });
      const first = h.webhook(id);
      h.settle(id, 'captured');
      const later = h.webhook(id);
      const a = h.adapter.readWebhook(first.raw, headerOf(first.headers));
      const b = h.adapter.readWebhook(later.raw, headerOf(later.headers));
      expect(b.kind === 'PAYMENT' && b.payment.id).toBe(id);
      expect(b.kind === 'PAYMENT' && b.payment.state).toBe('CAPTURED');
      expect(a.eventKey).not.toBe(b.eventKey);
    });

    it('refuses a webhook whose body was changed, or that is not signed', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const { raw, headers } = h.webhook(h.pay(providerOrderId));
      const tampered = Buffer.from(raw.toString('utf8').replace('10.15', '99.15').replace('1015', '9915'));
      expect(tampered.equals(raw)).toBe(false);
      expect(() => h.adapter.readWebhook(tampered, headerOf(headers))).toThrow(expect.objectContaining({ statusCode: 400 }));
      expect(() => h.adapter.readWebhook(raw, () => undefined)).toThrow(expect.objectContaining({ statusCode: 400 }));
    });

    it('ignores a signed event that is not about a payment', () => {
      const h = make();
      const { raw, headers } = h.otherEvent();
      expect(h.adapter.readWebhook(raw, headerOf(headers)).kind).toBe('IGNORED');
    });

    it('reads the browser result, and refuses a forged one where the provider signs it', async () => {
      const h = make();
      const { providerOrderId } = await open(h);
      const id = h.pay(providerOrderId);
      const result = h.adapter.readBrowserResult(h.browserResult(providerOrderId, id));
      expect(result?.providerOrderId).toBe(providerOrderId);
      expect([id, null]).toContain(result?.paymentId);
      if (h.signsBrowserResult) {
        const other = h.pay(providerOrderId);
        const forged = { ...h.browserResult(providerOrderId, id) };
        const swapped = h.browserResult(providerOrderId, other);
        for (const [k, v] of Object.entries(swapped)) if (typeof v === 'string' && v === other) forged[k] = v;
        expect(h.adapter.readBrowserResult(forged)).toBeNull();
      }
      expect(h.adapter.readBrowserResult({})).toBeNull();
    });
  });
}
