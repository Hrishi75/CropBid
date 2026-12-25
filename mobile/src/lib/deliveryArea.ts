// =============================================================================
// Do we deliver here? Where the phone is, and where the bag goes
// =============================================================================
// Two different questions (server: utils/retailCities).
//
// WHERE THE PHONE IS answers "do you deliver to me?" before anybody shops. The
// phone looks up the PIN code it is near, and that is checked against the same
// PIN codes as the address, so this screen cannot say yes and checkout no. When
// the phone finds no PIN code, the circle the server sends with each city
// decides instead.
//
// CropBid is never sent this position or the PIN code found. The lookup is
// Android's own (Geocoder), which asks GOOGLE: /privacy and the Play data safety
// answers say so (docs/play-store-launch.md).
//
// It is a guess, off by a kilometre or two, so the screen says "near", the PIN
// code is not carried to checkout, and the cities stay there to pick by hand. A
// son in Pune can also order for his parents in Nagpur.
//
// WHERE THE BAG GOES is the PIN code in the delivery address. That is the rule,
// and the server checks it on every order. Checked here as well so that the
// shopper is told while typing rather than after pressing Place order.
//
// APPROXIMATE LOCATION ONLY, HERE. Telling Nagpur from Wardha needs a kilometre
// or two, and people are warier of the exact one, so this asks Android for the
// approximate position alone. The exact spot of a door is a separate button at
// the address (lib/doorSpot). Somebody who has allowed that already gets a
// closer PIN code here for nothing.
//
// The website has the same file, client/src/utils/deliveryArea.ts: change both.
// A browser cannot look up a PIN code, so there the circle always decides.
// =============================================================================

import * as Location from 'expo-location';
import { useEffect, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { retailCities } from '../api/endpoints';
import type { RetailCity } from '../api/types';

export type Whereabouts =
  /** `pin`: the PIN code the phone thinks it is near, '' when it could not say. */
  | { kind: 'inside'; city: string; pin: string }
  | { kind: 'outside'; pin: string }
  /** They said no. `settings`: Android will not show the question again. */
  | { kind: 'refused'; settings: boolean }
  /** Location is off, or no answer came in time. */
  | { kind: 'unknown' };

const GIVE_UP_MS = 20_000;
// The PIN code is a nicety over the circle, so it gets less patience.
const PIN_GIVE_UP_MS = 6_000;

/** Kilometres between two points, near enough at city scale. */
export function kmBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const x = (lng2 - lng1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  return Math.hypot((lat2 - lat1) * rad, x) * 6371;
}

export function cityAt(lat: number, lng: number, places: RetailCity[]): RetailCity | null {
  // A city whose every PIN code was taken off is one nobody can order in.
  return places.find((p) =>
    p.pins?.length !== 0 && p.lat != null && p.lng != null && p.radiusKm != null && kmBetween(lat, lng, p.lat, p.lng) <= p.radiusKm,
  ) ?? null;
}

const inTime = <T,>(work: Promise<T>, ms: number): Promise<T> => Promise.race([
  work,
  new Promise<T>((_, no) => { setTimeout(() => no(new Error('no answer in time')), ms); }),
]);

/** The PIN code at a position, or '' when the phone cannot say. Never throws. */
async function pinAt(latitude: number, longitude: number): Promise<string> {
  try {
    const found = await inTime(Location.reverseGeocodeAsync({ latitude, longitude }), PIN_GIVE_UP_MS);
    return found.map((a) => pinDigits(a.postalCode ?? '')).find((p) => p.length === 6) ?? '';
  } catch {
    return '';
  }
}

/** The PIN code decides when there is one; the circle when there is not. */
function answerFor(pin: string, lat: number, lng: number, places: RetailCity[]): Whereabouts {
  const known = pin !== '' && places.some((p) => p.pins?.length);
  const place = known ? places.find((p) => covers(p, pin)) : cityAt(lat, lng, places);
  return place ? { kind: 'inside', city: place.city, pin } : { kind: 'outside', pin };
}

/** Asks for approximate location alone. expo-location would ask Android for exact as well. */
async function askRoughly(): Promise<{ granted: boolean; canAskAgain: boolean; denied: boolean }> {
  if (Platform.OS === 'android') {
    const got = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
    return { granted: got === 'granted', canAskAgain: got !== 'never_ask_again', denied: got !== 'granted' };
  }
  const got = await Location.requestForegroundPermissionsAsync();
  return { granted: got.granted, canAskAgain: got.canAskAgain, denied: got.status === 'denied' };
}

/**
 * Asks for location if it has not been allowed yet. Never throws. `latest` is
 * the list as it is now: an app stays open for days, and an admin may have added
 * or taken off a PIN code since it loaded `places`.
 */
export async function whereAmI(places: RetailCity[], latest: Promise<RetailCity[]>): Promise<Whereabouts> {
  // An older server sends the names alone. With no circles to compare against,
  // "we are not there" would be a guess.
  if (places.every((p) => p.lat == null)) return { kind: 'unknown' };
  try {
    const has = await Location.getForegroundPermissionsAsync();
    if (!has.granted) {
      const asked = await askRoughly();
      if (!asked.granted) {
        return asked.denied
          ? { kind: 'refused', settings: Platform.OS !== 'web' && !asked.canAskAgain }
          : { kind: 'unknown' };
      }
    }
    const exact = has.android?.accuracy === 'fine';

    // The phone's own location switch, which is separate from the permission.
    // Android can offer to turn it on; not timed, because a person is reading.
    if (!(await Location.hasServicesEnabledAsync())) {
      if (Platform.OS !== 'android') return { kind: 'unknown' };
      await Location.enableNetworkProviderAsync();
    }

    const at = (await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000, requiredAccuracy: exact ? 200 : 5_000 }))
      ?? (await inTime(Location.getCurrentPositionAsync({
        accuracy: exact ? Location.Accuracy.Balanced : Location.Accuracy.Low,
        mayShowUserSettingsDialog: false,
      }), GIVE_UP_MS));
    const { latitude, longitude } = at.coords;
    return answerFor(await pinAt(latitude, longitude), latitude, longitude, await latest);
  } catch {
    return { kind: 'unknown' };
  }
}

// =============================================================================
// PIN codes
// =============================================================================
/** What was typed as a PIN code, as up to six plain digits. */
export function pinDigits(typed: string): string {
  return typed
    .replace(/[\u0966-\u096f]/g, (ch) => String(ch.charCodeAt(0) - 0x0966))
    .replace(/\D/g, '')
    .slice(0, 6);
}

/**
 * A saved address and its PIN code, apart. The code is kept at the end of the
 * one line of text the address already is, where the server reads it. Found
 * anywhere else in the line, it fills the box and the line is left as written.
 */
export function splitPin(address: string): { text: string; pin: string } {
  const line = address.trim();
  const end = line.match(/^(?:([\s\S]*\D))?([1-9]\d{2})\s?(\d{3})[\s,.]*$/);
  if (end) return { text: (end[1] ?? '').replace(/[\s,.-]+$/, ''), pin: end[2] + end[3] };
  const within = line.match(/(?:^|\D)([1-9]\d{2})\s?(\d{3})(?!\d)/);
  return { text: line, pin: within ? within[1] + within[2] : '' };
}

export const joinPin = (text: string, pin: string): string => `${text.trim().replace(/[\s,]+$/, '')}, ${pin}`;

export type PinCheck =
  | { kind: 'ok' }
  | { kind: 'incomplete' }
  | { kind: 'outside' }
  /** We do go there, on another city's round. */
  | { kind: 'elsewhere'; city: string };

const covers = (place: RetailCity, pin: string) => (place.pins ?? []).includes(pin);

/** The city whose round reaches a PIN code, or null. */
export const cityForPin = (pin: string, places: RetailCity[]): string | null =>
  places.find((p) => covers(p, pin))?.city ?? null;

/** 'ok' when the list has not loaded: the server has the last word either way. */
export function checkPin(pin: string, city: string, places: RetailCity[]): PinCheck {
  if (!/^[1-9]\d{5}$/.test(pin)) return { kind: 'incomplete' };
  const mine = places.find((p) => p.city.toLowerCase() === city.toLowerCase());
  if (!mine?.pins || covers(mine, pin)) return { kind: 'ok' };
  const other = places.find((p) => covers(p, pin));
  return other ? { kind: 'elsewhere', city: other.city } : { kind: 'outside' };
}

/**
 * checkPin against the list as it is NOW. A screen can stay open for hours and an
 * admin may add a PIN code meanwhile, so a code this list would refuse is looked
 * up again as it is typed, and `recheck` does the same when the button is
 * pressed. With no answer, the server decides.
 */
export function usePinCheck(pin: string, city: string) {
  const [places, setPlaces] = useState<RetailCity[]>([]);
  const check = checkPin(pin, city, places);
  const refused = check.kind === 'outside' || check.kind === 'elsewhere' ? pin : '';

  useEffect(() => {
    let on = true;
    retailCities().then((rows) => { if (on) setPlaces(rows); }).catch(() => {});
    return () => { on = false; };
  }, [refused]);

  const recheck = async (code = pin): Promise<PinCheck> => {
    const now = checkPin(code, city, places);
    if (now.kind === 'ok' || now.kind === 'incomplete') return now;
    const rows = await retailCities().catch((): RetailCity[] => []);
    if (rows.length > 0) setPlaces(rows);
    return checkPin(code, city, rows);
  };
  return { check, recheck };
}
