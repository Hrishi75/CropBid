// =============================================================================
// Whether this phone gets notifications, and for whom
// =============================================================================
// What a person wants (updates, offers) lives on their account, on the server.
// What this file remembers is about the PHONE, which people share: what each
// account answered when the card asked, and which account's alerts are being
// sent here, so they can be stopped when that person signs out.
//
// "NOT NOW" MEANS NOT NOW. Android 12 and older never ask, so notifications are
// allowed there from the start; nothing is sent to an account that has not said
// yes here, whatever Android would let us do.
//
// WORK STARTED FOR ONE PERSON STOPS WHEN THEY LEAVE. Asking Android, Google or
// the server can take seconds, and the phone can change hands meanwhile. So
// every step checks that the person it is for is still the one signed in, and
// the server checks again (notification.controller).
// =============================================================================

import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { forgetPhone, registerPhone, setNotificationPreferences } from '../api/endpoints';
import type { User } from '../api/types';
import { askPushPermission, getPushToken, mutedKinds, pushPermission, type PushKind } from './push';

export interface AlertChoice {
  /** Order and deal alerts. */
  updates: boolean;
  /** Offers and news from CropBid. */
  offers: boolean;
}

/** What the switches show, and which of them only Android's settings can turn on. */
export interface AlertState extends AlertChoice {
  muted: Record<PushKind, boolean>;
}

interface Remembered {
  /** Each account's answer on this phone, by user id. */
  answers: Record<string, 'yes' | 'no'>;
  /** Whose alerts are being sent here, or null. */
  phone: { userId: string; token: string } | null;
}

const KEY = 'cropbid.push';

async function read(): Promise<Remembered> {
  try {
    const raw = Platform.OS === 'web'
      ? globalThis.localStorage?.getItem(KEY)
      : await SecureStore.getItemAsync(KEY);
    return { answers: {}, phone: null, ...(raw ? (JSON.parse(raw) as Partial<Remembered>) : {}) };
  } catch {
    return { answers: {}, phone: null };
  }
}

async function write(r: Remembered): Promise<void> {
  const value = JSON.stringify(r);
  if (Platform.OS === 'web') globalThis.localStorage?.setItem(KEY, value);
  else await SecureStore.setItemAsync(KEY, value);
}

// Who is signed in right now, set the moment it changes and not in turn.
let current: string | null = null;

// ONE AT A TIME. Signing out of A and into B stops one and starts the other,
// and both read and write the same record.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

/** Has this account answered the card on this phone? */
export async function hasAnswered(userId: string): Promise<boolean> {
  return userId in (await read()).answers;
}

export function answerNotNow(userId: string): Promise<void> {
  return inTurn(async () => {
    const r = await read();
    await write({ ...r, answers: { ...r.answers, [userId]: 'no' } });
  });
}

/** What this phone is really getting for this account, for the switches. */
export async function currentAlerts(user: User): Promise<AlertState> {
  const allowed = (await pushPermission()) === 'granted';
  const on = allowed && (await read()).answers[user.id] === 'yes';
  // With the whole app blocked the kinds say nothing: that comes first.
  const muted = allowed ? await mutedKinds() : { updates: false, offers: false };
  return {
    updates: on && !muted.updates && user.pushUpdates !== false,
    offers: on && !muted.offers && user.pushOffers === true,
    muted,
  };
}

async function register(userId: string): Promise<boolean> {
  const token = await getPushToken();
  if (!token || current !== userId) return false;
  // Remembered BEFORE the server is told. If its answer is lost, signing out
  // still knows there is something to stop.
  await write({ ...(await read()), phone: { userId, token } });
  if (current !== userId) return false;
  await registerPhone(userId, token);
  return true;
}

/**
 * Save what they want and start sending here. 'blocked': Android has been told
 * no and will not ask again, so only its settings can change it. 'later': saved,
 * but the phone could not be reached for an address; the next launch retries.
 * 'left': they signed out while Android was asking, so nothing was saved. A
 * kind left out of `choice` is not changed.
 */
export function chooseAlerts(
  userId: string,
  choice: Partial<AlertChoice>,
): Promise<'on' | 'off' | 'blocked' | 'later' | 'left'> {
  return inTurn(async () => {
    const allowed = !(choice.updates || choice.offers) || (await askPushPermission());
    if (current !== userId) return 'left';
    if (!allowed) return 'blocked';
    // The choice first, so nothing they did not ask for is sent in between.
    await setNotificationPreferences(userId, choice);
    const r = await read();
    await write({ ...r, answers: { ...r.answers, [userId]: 'yes' } });
    if (!choice.updates && !choice.offers) return 'off';
    return (await register(userId)) ? 'on' : 'later';
  });
}

/**
 * Match what is sent here to who is signed in: stop the last account's alerts,
 * start this one's if they said yes. Run when the account changes and when the
 * app is opened, which is also how a sign-out made with no signal catches up.
 */
export function syncPhone(userId: string | null): Promise<void> {
  current = userId;
  return inTurn(async () => {
    // Somebody else has signed in or out since, and their turn is coming.
    if (current !== userId) return;
    const r = await read();
    if (r.phone && r.phone.userId !== userId) {
      await forgetPhone(r.phone.userId, r.phone.token);
      await write({ ...r, phone: null });
    }
    if (userId && r.answers[userId] === 'yes' && (await pushPermission()) === 'granted') {
      await register(userId);
    }
  }).catch((e) => {
    // No signal. The record is kept, so the next opening tries again.
    console.warn('[push] will try again', e instanceof Error ? e.message : e);
  });
}
