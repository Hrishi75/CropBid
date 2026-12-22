import { afterEach, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { config } from '../config';
import { paymentsEnabled } from './paymentsEnabled';
import { getRetailRules } from '../controllers/browse.controller';

const original = { ...config.razorpay };
afterEach(() => { Object.assign(config.razorpay, original); });

const setKeys = (keyId: string, keySecret: string) => Object.assign(config.razorpay, { keyId, keySecret });

describe('paymentsEnabled', () => {
  it('needs both keys, because either one alone cannot take a payment', () => {
    setKeys('', '');
    expect(paymentsEnabled()).toBe(false);
    setKeys('id', '');
    expect(paymentsEnabled()).toBe(false);
    setKeys('', 'value');
    expect(paymentsEnabled()).toBe(false);
    setKeys('id', 'value');
    expect(paymentsEnabled()).toBe(true);
  });

  it.each([[false, ''], [true, 'set']])('is served with the retail rules as %s', async (expected, key) => {
    setKeys(key, key);
    let body: Record<string, unknown> = {};
    const res = { json: (b: Record<string, unknown>) => { body = b; } } as unknown as Response;
    await getRetailRules({} as Request, res, () => {});
    expect(body.paymentsEnabled).toBe(expected);
  });
});
