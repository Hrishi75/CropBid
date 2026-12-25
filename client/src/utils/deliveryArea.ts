// =============================================================================
// Do we deliver here? Where the visitor is, and where the bag goes
// =============================================================================
// Two different questions (server: utils/retailCities). The app has the same
// file, mobile/src/lib/deliveryArea.ts: change both.
//
// WHERE THE VISITOR IS answers "do you deliver to me?" before anybody shops, in
// two ways. A PIN code typed on the city picker is checked against the list an
// admin keeps, which is the answer to trust. "Use my location" can only compare
// with the circle the server sends with each city, because a browser cannot look
// up a PIN code the way the app's phone does, so it never sees a code an admin
// added outside the circle. That position is never sent to CropBid and never
// saved (the exact spot of a door is a separate button at checkout: doorSpot). The cities stay on screen to pick by hand, because a son in Pune can
// order for his parents in Nagpur.
//
// WHERE THE BAG GOES is the PIN code in the delivery address. That is the rule,
// and the server checks it on every order. Checked here as well so that the
// shopper is told while typing rather than after pressing Place order.
// =============================================================================

import { useEffect, useState } from 'react';
import api from '../lib/axios';

/**
 * A city we deliver to homes in: GET /browse/cities. The rest is optional,
 * because the site can go live a few minutes before the API that sends it.
 */
export interface RetailCity {
  city: string;
  state: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  /** Kept by an admin (Admin → Delivery areas). */
  pins?: string[];
}

export type Whereabouts =
  | { kind: 'inside'; city: string }
  | { kind: 'outside' }
  | { kind: 'refused' }
  /** No location in this browser, or no answer came in time. */
  | { kind: 'unknown' };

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

/**
 * The browser asks the visitor first, if it has not already. Never rejects.
 * `latest` is the list as it is now, not as it was when the page opened.
 */
export function whereAmI(places: RetailCity[], latest: Promise<RetailCity[]>): Promise<Whereabouts> {
  return new Promise((done) => {
    // With no circles to compare against, "we are not there" would be a guess.
    if (!('geolocation' in navigator) || places.every((p) => p.lat == null)) return done({ kind: 'unknown' });
    navigator.geolocation.getCurrentPosition(
      async ({ coords }) => {
        const place = cityAt(coords.latitude, coords.longitude, await latest);
        done(place ? { kind: 'inside', city: place.city } : { kind: 'outside' });
      },
      (err) => done({ kind: err.code === err.PERMISSION_DENIED ? 'refused' : 'unknown' }),
      // Roughly is enough to tell one city from another, and much quicker.
      { enableHighAccuracy: false, timeout: 20_000, maximumAge: 10 * 60_000 },
    );
  });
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

const served = (): Promise<RetailCity[]> => api.get<RetailCity[]>('/browse/cities').then(({ data }) => data ?? []);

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
    served().then((rows) => { if (on) setPlaces(rows); }).catch(() => {});
    return () => { on = false; };
  }, [refused]);

  const recheck = async (code = pin): Promise<PinCheck> => {
    const now = checkPin(code, city, places);
    if (now.kind === 'ok' || now.kind === 'incomplete') return now;
    const rows = await served().catch((): RetailCity[] => []);
    if (rows.length > 0) setPlaces(rows);
    return checkPin(code, city, rows);
  };
  return { check, recheck };
}
