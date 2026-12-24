import { describe, expect, it } from 'vitest';
import { FRESH_CATEGORIES, FRESH_ITEMS, withFresh } from './freshCatalogue';
import { dayLabel, istDay, istMidnight, shiftDay } from './istDay';
import { COMMODITIES } from '../services/mandiCommodities';

describe('the Fresh list', () => {
  it('has one row per key and a name in all three languages', () => {
    expect(new Set(FRESH_ITEMS.map((i) => i.key)).size).toBe(FRESH_ITEMS.length);
    expect(new Set(FRESH_ITEMS.map((i) => i.name)).size).toBe(FRESH_ITEMS.length);
    for (const i of FRESH_ITEMS) {
      expect(i.key).toMatch(/^[a-z0-9-]+$/);
      expect(i.hi, i.key).toMatch(/[ऀ-ॿ]/);
      expect(i.mr, i.key).toMatch(/[ऀ-ॿ]/);
    }
  });

  // A misspelt feed name does not fail: that item just never shows a mandi rate.
  it('names only crops the mandi feed table knows', () => {
    const known = new Set(COMMODITIES.flatMap((c) => [c.id, ...c.names]));
    for (const i of FRESH_ITEMS) if (i.feed) expect(known.has(i.feed), `${i.key}: ${i.feed}`).toBe(true);
  });

  it('gives every item sizes that go up, in whole grams, each a multiple a stepper can reach', () => {
    for (const i of FRESH_ITEMS) {
      expect(i.packsKg.length, i.key).toBeGreaterThan(0);
      const grams = i.packsKg.map((kg) => Math.round(kg * 1000));
      expect(grams, i.key).toEqual([...new Set(grams)].sort((a, b) => a - b));
      grams.forEach((g, n) => expect(Math.abs(g - i.packsKg[n] * 1000)).toBeLessThan(1e-6));
    }
  });

  it('has something in every section', () => {
    for (const c of FRESH_CATEGORIES) expect(FRESH_ITEMS.some((i) => i.category === c)).toBe(true);
  });

  it('marks only its own items', () => {
    expect(withFresh({ freshKey: 'cow-milk' }).fresh).toMatchObject({ liquid: true });
    expect(withFresh({ freshKey: 'tomato' }).fresh).toMatchObject({ category: 'veg', packsKg: [0.5, 1, 2] });
    expect(withFresh({ freshKey: null }).fresh).toBeNull();
    expect(withFresh({ freshKey: 'not-a-thing' }).fresh).toBeNull();
  });
});

describe("India's day", () => {
  it('turns over at midnight in India, not at midnight UTC', () => {
    expect(istDay(new Date('2026-12-24T18:29:59Z'))).toBe('2026-12-24');
    expect(istDay(new Date('2026-12-24T18:30:00Z'))).toBe('2026-12-25');
    expect(istMidnight('2026-12-25').toISOString()).toBe('2026-12-24T18:30:00.000Z');
  });
  it('steps over month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2027-03-01', -1)).toBe('2027-02-28');
    expect(dayLabel('2026-12-25')).toMatch(/Fri.*25.*Dec/);
  });
});
