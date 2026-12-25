// =============================================================================
// The exact spot of a door
// =============================================================================
// Pressed once, by somebody standing at the address, so that whoever delivers in
// the morning can be guided to the door while they are asleep. Kept with the
// address and copied onto each order; a shop never sees it (server:
// utils/deliverySpot, which has the last word on whether it can be there).
//
// It listens for up to fifteen seconds rather than taking the first answer: the
// first one is usually hundreds of metres off and a better one follows. Anything
// it is still unsure of after that is not saved, because a wrong spot is worse
// than none. That is also what stops a computer with no GPS, which knows only
// roughly where its internet comes from.
//
// The app has the same file, mobile/src/lib/doorSpot.ts: change both.
// =============================================================================

import api from '../lib/axios';
import { kmBetween, splitPin, type RetailCity } from './deliveryArea';

export interface Spot { lat: number; lng: number }

/** A spot, and the address it was saved at. It counts for that address only. */
export interface DoorSpot extends Spot {
  at: string;
  /** How sure the browser was. Absent on one that came from a saved address. */
  metres?: number;
}

export type SpotAnswer =
  | { kind: 'found'; spot: Spot; metres: number }
  | { kind: 'refused' }
  /** Allowed, but never sure enough, or there is no location here at all. */
  | { kind: 'unsure' }
  /** Not in the city this address is in, so they are not at it. */
  | { kind: 'far' };

const SURE_M = 20;
const ENOUGH_M = 50;
const LISTEN_MS = 15_000;
const CITIES_MS = 5_000;
// A browser may tuck its question into a corner where nobody sees it.
const QUESTION_MS = 30_000;
/** The server's own limit, so that being far away is said at once. */
const WITHIN_KM = 30;

/**
 * One address however it is spaced or punctuated, '' until there is a whole one.
 * The PIN code counts the same in its own box or typed on the end of the line.
 */
export function doorKey(text: string, pin: string): string {
  const end = splitPin(text);
  const code = pin || end.pin;
  const line = (end.pin === code ? end.text : text).toLowerCase().replace(/[\s,.]+/g, ' ').trim();
  return line.length >= 6 && code.length === 6 ? `${line} ${code}` : '';
}

/** The spot, if it was saved at this very address. */
export const spotFor = (spot: DoorSpot | null, at: string): DoorSpot | null => (spot && at !== '' && spot.at === at ? spot : null);

/** The two columns of a saved address as one, or null. */
export const savedSpot = (a: { lat?: number | null; lng?: number | null }, at: string): DoorSpot | null =>
  a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng, at } : null;

/** The spot in Google Maps. Coordinates only: a typed address does not go in a URL. */
export const mapUrl = ({ lat, lng }: Spot): string => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

/** The way there, for whoever is delivering. */
export const routeUrl = ({ lat, lng }: Spot): string => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

type Heard = GeolocationCoordinates | 'refused' | null;

/** The best position heard in LISTEN_MS, or sooner once it is sure or nobody is waiting. */
function listen(left: AbortSignal): Promise<Heard> {
  return new Promise((done) => {
    if (!('geolocation' in navigator) || left.aborted) return done(null);
    let best: GeolocationCoordinates | null = null;
    let timer = window.setTimeout(() => stop(), QUESTION_MS);
    const stop = (answer: Heard = best) => {
      window.clearTimeout(timer);
      navigator.geolocation.clearWatch(watch);
      done(answer);
    };
    const watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        // From the first answer, not the press: the person was reading a question.
        if (!best) {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => stop(), LISTEN_MS);
        }
        if (!best || coords.accuracy < best.accuracy) best = coords;
        if (best.accuracy <= SURE_M) stop();
      },
      (err) => stop(err.code === err.PERMISSION_DENIED ? 'refused' : best),
      { enableHighAccuracy: true, timeout: LISTEN_MS, maximumAge: 0 },
    );
    left.addEventListener('abort', () => stop(null));
  });
}

/**
 * Where our cities are, or none if that is slow to come. They only let us say
 * "you are not there" at once, and the server refuses a far spot itself, so an
 * optional button must never keep somebody from ordering while this is awaited.
 */
function cityList(left: AbortSignal): Promise<RetailCity[]> {
  return new Promise((done) => {
    const mine = new AbortController();
    const stop = () => { mine.abort(); done([]); };
    const timer = window.setTimeout(stop, CITIES_MS);
    left.addEventListener('abort', stop);
    api.get<RetailCity[]>('/browse/cities', { signal: mine.signal })
      .then((r) => done(r.data), () => done([]))
      .finally(() => window.clearTimeout(timer));
  });
}

/** Where this device is, exactly, for an address in this city. Never throws. */
export async function findDoor(city: string, left: AbortSignal): Promise<SpotAnswer> {
  const places = cityList(left);
  const heard = await listen(left);
  if (heard === 'refused') return { kind: 'refused' };
  if (!heard) return { kind: 'unsure' };
  // Being in another city is certain enough from a rough answer.
  const spot = { lat: heard.latitude, lng: heard.longitude };
  const place = (await places).find((p) => p.city.toLowerCase() === city.toLowerCase());
  if (place?.lat != null && place.lng != null
    && kmBetween(spot.lat, spot.lng, place.lat, place.lng) > WITHIN_KM + heard.accuracy / 1000) return { kind: 'far' };
  if (heard.accuracy > ENOUGH_M) return { kind: 'unsure' };
  return { kind: 'found', spot, metres: Math.max(1, Math.round(heard.accuracy)) };
}
