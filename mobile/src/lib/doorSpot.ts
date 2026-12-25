// =============================================================================
// The exact spot of a door
// =============================================================================
// Pressed once, by somebody standing at the address, so that whoever delivers in
// the morning can be guided to the door while they are asleep. Kept with the
// address and copied onto each order; a shop never sees it (server:
// utils/deliverySpot, which has the last word on whether it can be there).
//
// THIS IS THE ONLY PLACE THE APP ASKS FOR EXACT LOCATION, and only after the
// button. The city screen asks for approximate alone (lib/deliveryArea). Google
// has a form for exact location, and reads this rule in docs/play-store-launch.md.
//
// It listens for up to fifteen seconds rather than taking the first answer: the
// first one is usually the phone mast's, hundreds of metres off, and the satellite
// fix follows. Anything it is still unsure of after that is not saved, because a
// wrong spot is worse than none.
//
// The website has the same file, client/src/utils/doorSpot.ts: change both.
// =============================================================================

import * as Location from 'expo-location';
import { PermissionsAndroid, Platform } from 'react-native';
import { retailCities } from '../api/endpoints';
import type { RetailCity, Spot } from '../api/types';
import { kmBetween, splitPin } from './deliveryArea';

/** A spot, and the address it was saved at. It counts for that address only. */
export interface DoorSpot extends Spot {
  at: string;
  /** How sure the phone was. Absent on one that came from the address book. */
  metres?: number;
}

export type SpotAnswer =
  | { kind: 'found'; spot: Spot; metres: number }
  /** They said no. `settings`: Android will not show the question again. */
  | { kind: 'refused'; settings: boolean }
  /** They allowed approximate location only, which is a street or two out. */
  | { kind: 'rough'; settings: boolean }
  /** Allowed, but the phone never got sure enough. */
  | { kind: 'unsure' }
  /** Not in the city this address is in, so they are not at it. */
  | { kind: 'far' };

const SURE_M = 20;
const ENOUGH_M = 50;
const LISTEN_MS = 15_000;
const CITIES_MS = 5_000;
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

async function askExactly(): Promise<SpotAnswer | null> {
  if (Platform.OS !== 'android') {
    const allowed = await Location.requestForegroundPermissionsAsync();
    if (!allowed.granted) return { kind: 'refused', settings: Platform.OS !== 'web' && !allowed.canAskAgain };
    return allowed.ios?.accuracy === 'reduced' ? { kind: 'rough', settings: true } : null;
  }
  // Android wants the two asked for together, and lets the person choose either.
  const { ACCESS_FINE_LOCATION: exact, ACCESS_COARSE_LOCATION: rough } = PermissionsAndroid.PERMISSIONS;
  const got = await PermissionsAndroid.requestMultiple([exact, rough]);
  if (got[exact] === 'granted') return null;
  const settings = got[exact] === 'never_ask_again';
  return got[rough] === 'granted' ? { kind: 'rough', settings } : { kind: 'refused', settings };
}

/** The best position heard in LISTEN_MS, or sooner once it is sure or nobody is waiting. */
function listen(left: AbortSignal): Promise<Location.LocationObject | null> {
  return new Promise((done) => {
    let best: Location.LocationObject | null = null;
    let over = false;
    let sub: Location.LocationSubscription | undefined;
    const stop = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      sub?.remove();
      done(best);
    };
    const timer = setTimeout(stop, LISTEN_MS);
    left.addEventListener('abort', stop);
    if (left.aborted) return stop();
    const metres = (l: Location.LocationObject) => l.coords.accuracy ?? Infinity;
    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Highest, timeInterval: 1000, distanceInterval: 0, mayShowUserSettingsDialog: false },
      (heard) => {
        if (!best || metres(heard) < metres(best)) best = heard;
        if (metres(best) <= SURE_M) stop();
      },
      stop,
    ).then((s) => { sub = s; if (over) s.remove(); }, stop);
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
    const timer = setTimeout(stop, CITIES_MS);
    left.addEventListener('abort', stop);
    retailCities(mine.signal).then(done, () => done([])).finally(() => clearTimeout(timer));
  });
}

/**
 * Where the phone is, exactly, for an address in this city. Never throws. `left`
 * is aborted when the screen goes, so the phone is not read with nobody looking.
 */
export async function findDoor(city: string, left: AbortSignal): Promise<SpotAnswer> {
  try {
    const no = await askExactly();
    if (no) return no;
    // The phone's own location switch. Android offers to turn it on.
    if (Platform.OS === 'android' && !(await Location.hasServicesEnabledAsync())) await Location.enableNetworkProviderAsync();

    const places = cityList(left);
    const heard = await listen(left);
    const metres = heard?.coords.accuracy;
    if (!heard || metres == null) return { kind: 'unsure' };
    // Being in another city is certain enough from a rough answer.
    const spot = { lat: heard.coords.latitude, lng: heard.coords.longitude };
    const place = (await places).find((p) => p.city.toLowerCase() === city.toLowerCase());
    if (place?.lat != null && place.lng != null && kmBetween(spot.lat, spot.lng, place.lat, place.lng) > WITHIN_KM + metres / 1000) return { kind: 'far' };
    if (metres > ENOUGH_M) return { kind: 'unsure' };
    return { kind: 'found', spot, metres: Math.max(1, Math.round(metres)) };
  } catch {
    return { kind: 'unsure' };
  }
}
