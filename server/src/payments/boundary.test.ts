// Provider code stays in src/payments. A business rule that imports a
// provider's library, calls its API or checks its signature is the change
// that would make swapping providers touch deals and baskets again.

import fs from 'fs';
import path from 'path';
import { it, expect } from 'vitest';

const SRC = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' || entry.name === 'payments' ? [] : sourceFiles(full);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
  });
}

it('no server code outside src/payments talks to a provider directly', () => {
  const offenders = sourceFiles(SRC).filter((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return /from ['"]razorpay['"]|require\(['"]razorpay['"]\)|cashfree\.com|api\.razorpay\.com|x-razorpay-signature|x-webhook-signature/.test(text);
  });
  expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
});

it('the check would catch an import if there were one', () => {
  expect(/from ['"]razorpay['"]/.test("import Razorpay from 'razorpay';")).toBe(true);
});
