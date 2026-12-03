// =============================================================================
// Amount conversions shared by the adapters
// =============================================================================
// CropBid works in whole paise. Providers do not agree: Razorpay sends integer
// paise, Cashfree sends rupees with up to two decimals. Each conversion refuses
// anything it cannot read exactly, because recording a guess about money is
// worse than asking the provider again.
// =============================================================================

import { ApiError } from '../utils/ApiError';

const UNREADABLE = 'Payment details from the provider are incomplete';

/** Integer paise, as a number or a digit string, to bigint. Positive only. */
export function paiseFromSubunits(raw: unknown): bigint {
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new ApiError(400, UNREADABLE);
  return BigInt(n);
}

/**
 * Rupees with at most two decimals, as a number or a decimal string, to paise.
 * Positive only. 10.15 is 1015 paise, never 1014.
 */
export function paiseFromRupees(raw: unknown): bigint {
  const text = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : raw;
  if (typeof text !== 'string') throw new ApiError(400, UNREADABLE);
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new ApiError(400, UNREADABLE);
  const paise = BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
  if (paise <= 0n) throw new ApiError(400, UNREADABLE);
  return paise;
}

/** Paise to rupees as exact decimal text, e.g. 1015n to "10.15". */
export function rupeesText(paise: bigint): string {
  if (paise < 0n) throw new Error('A negative amount cannot be charged');
  const whole = paise / 100n;
  const part = (paise % 100n).toString().padStart(2, '0');
  return `${whole}.${part}`;
}

/** Paise to a JS number of paise, for a provider that takes integers. */
export function paiseNumber(paise: bigint): number {
  const n = Number(paise);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Amount out of range');
  return n;
}

/** Rupees as the rest of the schema stores them (Float), to whole paise. */
export function toPaise(amount: number): bigint {
  return BigInt(Math.round(amount * 100));
}
