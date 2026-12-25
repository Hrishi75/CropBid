// =============================================================================
// The exact spot of a door
// =============================================================================
// Indian addresses are often not findable from the words alone, and whoever
// does the round at six in the morning cannot ask somebody who is asleep. So the
// shopper presses one button while standing at the address, the phone gives its
// position, and that is kept beside the typed address and copied onto the order.
// It is where the DOOR is, not where the person is: nobody is followed, and
// nothing is asked of their phone on the morning itself.
//
// IT IS THE MOST PERSONAL THING ON AN ORDER. Admins see it, because CropBid does
// the delivering, and so does the shopper. A shop never does (CLAUDE.md §2d).
//
// A WRONG SPOT IS WORSE THAN NONE: with none, the typed address and the phone
// number are used; a wrong one is driven to. So it is optional everywhere, it is
// dropped when the address it was taken for changes, and one far from the city
// is refused.
// =============================================================================

import { z } from 'zod';
import { ApiError } from './ApiError';
import { kmBetween, retailPlace } from './retailCities';

export interface Spot { lat: number; lng: number }

export const spotSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

/**
 * How far from the middle of the city a door may be. Wider than the circles in
 * retailCities, because an admin may serve a PIN code outside them, and well
 * short of the 65 km between Nagpur and Wardha.
 */
export const SPOT_WITHIN_KM = 30;

/** The spot to store for an address in this city, to about 10 cm. Throws if it cannot be there. */
export function spotIn(city: string, spot: Spot): Spot {
  const place = retailPlace(city);
  if (!place || kmBetween(spot.lat, spot.lng, place.lat, place.lng) > SPOT_WITHIN_KM) {
    throw new ApiError(400, `The exact spot you saved is not in ${city}. Save it while you are at the address, or remove it and we will use the address you typed.`);
  }
  return { lat: Number(spot.lat.toFixed(6)), lng: Number(spot.lng.toFixed(6)) };
}

/** Two nullable columns as one answer. */
export const spotOf = (lat: number | null | undefined, lng: number | null | undefined): Spot | null =>
  lat != null && lng != null ? { lat, lng } : null;
