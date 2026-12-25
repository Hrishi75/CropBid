// =============================================================================
// Retail cities: where CropBid delivers to households
// =============================================================================
// The one list. The storefront's city picker, the shop list, a shop's own page
// and the order itself all read it, so a city taken off here disappears from
// every surface at once and cannot be ordered into by any path.
//
// Stock alone used to decide this: any city with live direct-sale stock was a
// delivery city. That made the footprint whatever sellers happened to list,
// not where anybody actually delivers. Pune shops still hold stock, and Pune is
// not on this list.
//
// WHERE SOMEONE IS AND WHERE IT GOES ARE TWO QUESTIONS, and each place answers
// both:
//
//   lat, lng, radiusKm  the circle a phone has to be in to be told "we deliver
//                       here". Sent to the clients, which do the sum on the
//                       device: this question never sends a position here.
//                       (The exact spot of a door is another matter, saved on
//                       purpose at an address: utils/deliverySpot.)
//                       A suggestion, not a rule, because a son in Pune can
//                       order for his parents in Nagpur.
//   PIN codes           the doors the round goes to. This is the rule, checked
//                       on every household order whatever the phone said,
//                       because the address is the only thing that gets
//                       delivered to. They are NOT here: an admin keeps them at
//                       Admin → Delivery areas (services/deliveryArea.service).
//
// Adding a city is adding it here, and changing the public pages that name
// the footprint in the same PR (CLAUDE.md §2). That is why a city is code and a
// PIN code is not: /terms names the cities, and names no PIN code.
// =============================================================================

import { toAsciiDigits } from './digits';

export interface RetailPlace {
  city: string;
  // The state is here because the picker shows it and CropBid's own Fresh
  // listings need one, and with no stock in a city there is no row to read it off.
  state: string;
  lat: number;
  lng: number;
  radiusKm: number;
}

/** A place with the PIN codes it covers today, whole and never a prefix. */
export type ServedPlace = RetailPlace & { pins: string[] };

export const RETAIL_PLACES: readonly RetailPlace[] = [
  // Kept inside the city: at 15 km it took in Kamptee and Hingna, whose PIN
  // codes are not served.
  { city: 'Nagpur', state: 'Maharashtra', lat: 21.1498, lng: 79.0806, radiusKm: 13 },
  { city: 'Wardha', state: 'Maharashtra', lat: 20.7417, lng: 78.6056, radiusKm: 10 },
];

export const RETAIL_CITIES: readonly string[] = RETAIL_PLACES.map((p) => p.city);

/** "Nagpur and Wardha", for a message that has to say where we do deliver. */
export const RETAIL_CITIES_TEXT = RETAIL_CITIES.join(' and ');

/** The served place a typed or saved city name means, in our own spelling. */
export function retailPlace(city: string | null | undefined): RetailPlace | null {
  const c = (city ?? '').trim().toLowerCase();
  return RETAIL_PLACES.find((p) => p.city.toLowerCase() === c) ?? null;
}

/** Kilometres between two points, near enough at city scale. */
export function kmBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const x = (lng2 - lng1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  return Math.hypot((lat2 - lat1) * rad, x) * 6371;
}

/** Case- and whitespace-insensitive, matching how listing locations are compared. */
export function isRetailCity(city: string | null | undefined): boolean {
  return retailPlace(city) !== null;
}

/**
 * Every PIN code written in an address, "440010" or "440 010", in any Indian
 * script's digits. A longer run of digits (a phone number) is not one. Read
 * from every starting digit, so "Flat 101 440 010" is not eaten as "101 440".
 */
export function pinsIn(address: string): string[] {
  return [...toAsciiDigits(address).matchAll(/(?<!\d)(?=([1-9]\d{2})\s?(\d{3})(?!\d))/g)].map((m) => m[1] + m[2]);
}

/** Why this address cannot be delivered to on this city's round, or null if it can. */
export function addressProblem(address: string, city: string, places: readonly ServedPlace[]): string | null {
  const found = pinsIn(address);
  if (found.length === 0) return 'Add the 6-digit PIN code to your delivery address.';
  const reached = places.filter((p) => found.some((pin) => p.pins.includes(pin))).map((p) => p.city);
  if (reached.includes(city)) return null;
  const pin = found[found.length - 1];
  return reached.length > 0
    ? `PIN code ${pin} is in ${reached[0]}, and this order is for ${city}. Change your delivery city first.`
    : `We don't deliver to PIN code ${pin} yet. CropBid delivers to homes in ${RETAIL_CITIES_TEXT} only.`;
}
