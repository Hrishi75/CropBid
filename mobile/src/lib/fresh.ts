// =============================================================================
// Fresh: CropBid's own list, as the app shows it
// =============================================================================
// The server sends everything that makes a listing one of CropBid's own items
// in `listing.fresh`: its sizes, its names in Hindi and Marathi, its emoji. So
// there is no copy of the list here, and an item added on the server is on
// every phone without an app update.
//
// A Fresh item is always priced and counted per kilo (a litre of milk is one
// kilo), so a pack's size in kilos is also what the order carries.
// =============================================================================

import type { FreshInfo, Listing, Unit } from '../api/types';
import { weightLabel, type PackVariant } from './catalog';
import { unitLabel } from './format';

/** The sizes to offer: the item's own, less any the day no longer has room for. */
export function freshPacks(listing: Listing): PackVariant[] {
  const { fresh, retailPricePerUnit: perKg } = listing;
  if (!fresh || perKg == null) return [];
  return fresh.packsKg
    // A hair of slack, because half a kilo taken off a float is not exact.
    .filter((kg) => kg <= listing.remainingQuantity + 1e-9)
    .map((kg) => ({
      label: weightLabel(kg, fresh.liquid),
      kg,
      units: kg,
      // To the paisa, because it is what the bill will charge.
      price: Math.round(perKg * kg * 100) / 100,
    }));
}

/** The name in the reader's language, with the English one under it. */
export function cropNames(listing: Pick<Listing, 'cropName' | 'fresh'>, lang: string): { name: string; also: string | null } {
  const local = lang === 'hi' ? listing.fresh?.hi : lang === 'mr' ? listing.fresh?.mr : null;
  return local ? { name: local, also: listing.cropName } : { name: listing.cropName, also: null };
}

/** Whether a search names this item, in any of the three languages. */
export function matchesSearch(listing: Listing, query: string): boolean {
  return [listing.cropName, listing.cropVariety, listing.fresh?.hi, listing.fresh?.mr]
    .some((s) => s?.toLowerCase().includes(query));
}

/** What a price is per: "kg", "litre", "qtl". */
export function soldBy(unit: Unit, fresh?: FreshInfo | null): string {
  return fresh?.liquid ? 'litre' : unitLabel(unit);
}

/** How much was bought: "500 g", "1.5 L", or a farm's own unit, "2 qtl". */
export function amountLabel(quantity: number, unit: Unit, fresh?: FreshInfo | null): string {
  return fresh || unit === 'KG'
    ? weightLabel(quantity, fresh?.liquid)
    : `${quantity.toLocaleString('en-IN', { maximumFractionDigits: 6 })} ${unitLabel(unit)}`;
}
