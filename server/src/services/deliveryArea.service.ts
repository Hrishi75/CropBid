// =============================================================================
// Delivery areas: the PIN codes CropBid delivers to, kept by an admin
// =============================================================================
// One row per PIN code, naming the city whose round goes there. The storefront,
// the app's "Use my location", both checkouts and every household order read
// this list, so a code added or taken off counts at once, with no deploy and no
// new app build.
//
// A PIN CODE BELONGS TO ONE CITY (it is the table's key), because an order is
// packed on one city's round. Moving one means removing it and adding it again.
//
// The CITIES are still code (utils/retailCities): the public pages name them.
// =============================================================================

import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { toAsciiDigits } from '../utils/digits';
import { RETAIL_PLACES, retailPlace, type ServedPlace } from '../utils/retailCities';

/** Every city with the PIN codes it covers right now. */
export async function servedPlaces(): Promise<ServedPlace[]> {
  const rows = await prisma.deliveryPin.findMany({ select: { pin: true, city: true }, orderBy: { pin: 'asc' } });
  return RETAIL_PLACES.map((p) => ({ ...p, pins: rows.filter((r) => r.city === p.city).map((r) => r.pin) }));
}

/** The admin page: the same list, with the area names nobody else needs. */
export async function listDeliveryAreas() {
  const rows = await prisma.deliveryPin.findMany({ select: { pin: true, city: true, area: true }, orderBy: { pin: 'asc' } });
  return RETAIL_PLACES.map(({ city, state }) => ({
    city,
    state,
    pins: rows.filter((r) => r.city === city).map(({ pin, area }) => ({ pin, area })),
  }));
}

/**
 * Puts PIN codes on a city's round, all of them or none. One already there is
 * not an error, and an area name typed with it replaces the old one.
 */
export async function addDeliveryPins(input: { city: string; pins: string[]; area?: string }) {
  const place = retailPlace(input.city);
  if (!place) throw new ApiError(400, `${input.city} is not a city CropBid delivers in.`);

  const pins = [...new Set(input.pins.map((p) => toAsciiDigits(p).trim()))];
  const bad = pins.filter((p) => !/^[1-9]\d{5}$/.test(p));
  if (bad.length > 0) throw new ApiError(400, `Not a 6-digit PIN code: ${bad.join(', ')}`);

  const added = await prisma.$transaction(async (tx) => {
    const { count } = await tx.deliveryPin.createMany({
      data: pins.map((pin) => ({ pin, city: place.city, area: input.area ?? '' })),
      skipDuplicates: true,
    });
    // Read after the write, so a code another admin gave to the other city a
    // moment ago is seen, and undoes this one.
    const taken = await tx.deliveryPin.findMany({ where: { pin: { in: pins }, city: { not: place.city } }, orderBy: { pin: 'asc' } });
    if (taken.length > 0) {
      throw new ApiError(409, `Already on another city's list: ${taken.map((t) => `${t.pin} (${t.city})`).join(', ')}. Remove it there first.`);
    }
    if (input.area) await tx.deliveryPin.updateMany({ where: { pin: { in: pins } }, data: { area: input.area } });
    return count;
  });
  return { city: place.city, pins, added };
}

/** Takes one off. Orders already placed there are left alone. */
export async function removeDeliveryPin(pin: string) {
  const row = await prisma.deliveryPin.findUnique({ where: { pin } });
  // Conditional on the row, so two admins pressing at once are not both told
  // that they did it.
  const { count } = row ? await prisma.deliveryPin.deleteMany({ where: { pin } }) : { count: 0 };
  if (!row || count === 0) throw new ApiError(404, `${pin} is not on the list any more.`);
  return row;
}
