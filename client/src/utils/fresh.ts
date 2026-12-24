// =============================================================================
// Fresh: CropBid's own list, as the website shows it
// =============================================================================
// The server sends everything that makes a listing one of CropBid's own items
// in `listing.fresh`: its sizes, its names in Hindi and Marathi, its emoji. So
// there is no copy of the list here, and an item added on the server shows up
// without a deploy.
//
// A Fresh item is always priced and counted per kilo (a litre of milk is one
// kilo), so a size in kilos is also what the order carries.
// =============================================================================

import type { FreshInfo, Listing } from '../types';
import { formatWeight } from './units';

export interface FreshPack { label: string; kg: number; price: number }

/** The sizes to offer: the item's own, less any the day no longer has room for. */
export function freshPacks(listing: Listing): FreshPack[] {
  const { fresh, retailPricePerUnit: perKg } = listing;
  if (!fresh || perKg == null) return [];
  return fresh.packsKg
    // A hair of slack, because half a kilo taken off a float is not exact.
    .filter((kg) => kg <= listing.remainingQuantity + 1e-9)
    .map((kg) => ({
      label: formatWeight(kg, fresh.liquid),
      kg,
      // To the paisa, because it is what the bill will charge.
      price: Math.round(perKg * kg * 100) / 100,
    }));
}

/** The name in the reader's language, with the English one under it. */
export function cropNames(
  item: { cropName: string; fresh?: FreshInfo | null },
  lang: string,
): { name: string; also: string | null } {
  const local = lang === 'hi' ? item.fresh?.hi : lang === 'mr' ? item.fresh?.mr : null;
  return local ? { name: local, also: item.cropName } : { name: item.cropName, also: null };
}

/** Whether a lower-cased search names this item, in any of the three languages. */
export function matchesSearch(listing: Listing, query: string): boolean {
  return [listing.cropName, listing.cropVariety, listing.fresh?.hi, listing.fresh?.mr]
    .some((s) => s?.toLowerCase().includes(query));
}

/** What a price is per: "kg", or "litre" for milk. */
export function soldBy(fresh?: FreshInfo | null): string {
  return fresh?.liquid ? 'litre' : 'kg';
}

/** What can be ordered right now: priced, and not all taken for the day. */
export function orderableFresh(listings: Listing[], query = ''): Listing[] {
  return listings.filter((l) => freshPacks(l).length > 0 && (query === '' || matchesSearch(l, query)));
}
