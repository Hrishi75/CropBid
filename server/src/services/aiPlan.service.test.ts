// =============================================================================
// "Tell me when it's ready", against a real Postgres
// =============================================================================
// Asking twice keeps the first date, taking it back clears it, and one person's
// answer never touches another's.
// =============================================================================

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { prisma } from '../lib/prisma';
import { getAiPlan, setAiPlanInterest } from './aiPlan.service';

const A = 'aiplan-a';
const B = 'aiplan-b';
const dateOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).aiPlanInterestAt;
const clean = () => prisma.user.deleteMany({ where: { id: { in: [A, B] } } });

beforeEach(async () => {
  await clean();
  for (const [i, id] of [A, B].entries()) {
    await prisma.user.create({ data: { id, name: id, role: 'FARMER', phone: `980000070${i}` } });
  }
});
afterAll(clean);

describe('AI plan interest', () => {
  it('starts as not asked', async () => {
    expect(await getAiPlan(A)).toEqual({ open: false, interested: false });
  });

  it('keeps the first date when asked again, and touches nobody else', async () => {
    expect((await setAiPlanInterest(A, true)).interested).toBe(true);
    const first = await dateOf(A);
    expect(first).not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    await setAiPlanInterest(A, true);
    expect(await dateOf(A)).toEqual(first);
    expect(await dateOf(B)).toBeNull();
  });

  it('can be taken back', async () => {
    await setAiPlanInterest(A, true);
    expect((await setAiPlanInterest(A, false)).interested).toBe(false);
    expect(await dateOf(A)).toBeNull();
  });
});
