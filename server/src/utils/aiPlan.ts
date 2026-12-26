// =============================================================================
// The AI plan: off, and coming soon as a paid plan (decided 2026-12-26)
// =============================================================================
// Two things are behind this: the AI helper that bargains over a bid, and
// speaking to fill in a listing or a request. Screens still show them, locked,
// with "Coming soon as a paid plan"; the server refuses them, so an app build
// or a tab from before this cannot use them either.
//
// NOT behind it: the automatic Hindi and Marathi translation of listings, which
// nobody opens and everybody reads.
//
// There is no plan to buy, so nothing here may be called a purchase. When there
// is one, this becomes a question about the account, not about the server. In
// the Android app that means Google Play's own billing (docs/play-store-launch.md).
// =============================================================================

import { config } from '../config';

export const AI_PLAN_CODE = 'AI_PLAN_COMING_SOON';

// Shown as it is by app builds from before the lock, on their AI helper screen.
export const AI_PLAN_MESSAGE = 'The AI helper is coming soon as a paid plan. It is not available yet.';

export function aiFeaturesOpen(): boolean {
  return config.aiFeaturesOpen;
}
