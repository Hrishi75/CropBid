// =============================================================================
// resumeAfterLogin — finish what a guest started before they logged in
// =============================================================================
// A guest who taps ADD on a shop's page is asked to log in. Logging in swaps
// the guest navigator for the shopper's, which starts on Home, so without this
// the shop and the item were both lost. The shop page records what was tapped;
// the shopper's Home takes it once and reopens that shop, which adds the item.
//
// A Fresh item is added the same way from Home itself, with no shop to reopen.
// The city a guest picked is kept too, so a new account is not asked for it a
// second time a minute later.
//
// The forecast is the other case: a guest sees a preview of it and logs in for
// the rest. It exists in every account's app, so RootNavigator reopens it
// whoever logged in. Only the latest of the two is kept: whatever they tapped
// last is what they logged in for.
//
// In memory, and short-lived: it only has to survive the sign-in, and a stale
// one must not send somebody to a shop they abandoned a while ago.
// =============================================================================

export interface PendingShopAdd {
  /** The shop to reopen, or null when the item was on Home (Fresh). */
  shopId: string | null;
  city: string;
  listingId: string;
  /** How much was tapped, in the listing's own unit. The shop page adds one pack. */
  units?: number;
}

const MAX_AGE_MS = 10 * 60 * 1000;

let pending: (PendingShopAdd & { at: number }) | null = null;
let forecastAt: number | null = null;
let guestCity = '';

export function rememberGuestCity(city: string): void {
  guestCity = city;
}

export function lastGuestCity(): string {
  return guestCity;
}

export function rememberForecast(): void {
  pending = null;
  forecastAt = Date.now();
}

export function forgetForecast(): void {
  forecastAt = null;
}

/** Whether to reopen the forecast, once: reading it clears it. */
export function takeForecast(): boolean {
  const at = forecastAt;
  forecastAt = null;
  return at !== null && Date.now() - at <= MAX_AGE_MS;
}

/** Signing out: nothing a previous person was doing reaches the next one. */
export function forgetAll(): void {
  pending = null;
  forecastAt = null;
  guestCity = '';
}

export function rememberShopAdd(next: PendingShopAdd): void {
  forecastAt = null;
  pending = { ...next, at: Date.now() };
}

export function forgetShopAdd(): void {
  pending = null;
}

/** The pending add, once: reading it clears it. Null when none or too old. */
export function takeShopAdd(): PendingShopAdd | null {
  const p = pending;
  pending = null;
  if (!p || Date.now() - p.at > MAX_AGE_MS) return null;
  return { shopId: p.shopId, city: p.city, listingId: p.listingId, units: p.units };
}
