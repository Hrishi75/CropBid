// =============================================================================
// The Fresh window — order before midnight, arrives next morning
// =============================================================================
// Quick and Fresh are not just two speeds. Quick is stock a shop already holds,
// so it can go out whenever someone orders. FRESH IS A BATCH: everything
// ordered during one day is bought together at the next morning's mandi and
// delivered that morning. One buying run, one delivery round.
//
// That makes the cutoff a real constraint rather than a marketing countdown.
// Miss midnight and there is no second mandi run to catch; the order simply
// joins the following day's batch.
//
//   Order any time on the 9th  ->  bought at the mandi on the 10th at dawn
//                              ->  delivered the morning of the 10th
//   Order 00:01 on the 10th    ->  delivered the morning of the 11th
//
// Everything here is pure and takes `now`, so the screens can render a live
// countdown and the behaviour stays testable without freezing a clock.
//
// The app has the same file (mobile/src/lib/freshWindow.ts): change both.
// =============================================================================

// The cutoff is midnight in India, which is the server's rule, so it is worked
// out from India's clock and not the visitor's own time zone. India has no
// daylight saving, so a day is always 24 hours.
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** The moment this day's Fresh orders close: the midnight, in India, that ends it. */
export function cutoffAfter(now: Date): Date {
  return new Date((Math.floor((now.getTime() + IST_MS) / DAY_MS) + 1) * DAY_MS - IST_MS);
}

/**
 * The morning an order placed at `now` actually arrives.
 *
 * Same calendar day as the cutoff: orders placed on the 9th close at midnight
 * and land on the morning of the 10th.
 */
export function deliveryMorning(now: Date): Date {
  return cutoffAfter(now);
}

/** Milliseconds left to make this batch. Never negative. */
export function msUntilCutoff(now: Date): number {
  return Math.max(0, cutoffAfter(now).getTime() - now.getTime());
}

/**
 * The time left, split into the digits a clock shows.
 *
 * Zero-padded strings rather than numbers, because every consumer of this is
 * rendering them into fixed-width boxes and "4" jumping to "04" as the hour
 * rolls over makes the whole row twitch.
 *
 * Hours are NOT capped at 24. The window is always less than a day, so two
 * digits is always enough, but returning the real number means a caller that
 * somehow gets a longer span shows something true rather than a wrapped value.
 */
export function remaining(now: Date): { hh: string; mm: string; ss: string; done: boolean } {
  const ms = msUntilCutoff(now);
  const total = Math.floor(ms / 1000);
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { hh: pad(hh), mm: pad(mm), ss: pad(ss), done: ms <= 0 };
}

/** Whether the morning an order placed at `placed` was due has already gone by. */
export function morningPassed(placed: Date, now: Date): boolean {
  return now.getTime() - deliveryMorning(placed).getTime() >= DAY_MS;
}

/** "Thu 10 Sep", in the reader's language: the day a shopper will be looking for it. */
export function formatDeliveryDay(date: Date, lang = 'en'): string {
  // nu-latn: Marathi would otherwise print the day as २५ beside prices in 0-9.
  return new Date(date.getTime() + IST_MS).toLocaleDateString(`${lang}-IN-u-nu-latn`, {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
  });
}
