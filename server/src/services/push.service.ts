// =============================================================================
// Push: the notification that reaches a phone with the app closed
// =============================================================================
// Sent through Expo's push service, which hands it to Google (and Apple, once
// there is an iPhone app). Two kinds, and people switch them separately:
//
//   updates  Order and deal alerts. Every bell notification is one, sent from
//            notification.service. On unless the person turns it off.
//   offers   News and offers an admin writes (offerBroadcast.service). Off
//            until the person turns it on.
//
// ONE PHONE PER ACCOUNT, because an account has one session. The address sits
// on User.pushToken and is cleared by every write that ends the session for
// safety, in the same statement, and by the app signing in anywhere else.
//
// NEVER THROWS AT A CALLER and is never awaited by one. The bell row is the
// record; a push that fails is a phone that did not buzz, not a lost alert.
//
// The server needs no key for this. EXPO_ACCESS_TOKEN is only for the optional
// "enhanced push security" switch in the Expo dashboard.
// =============================================================================

import { Prisma } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { ApiError } from '../utils/ApiError';
import { hashRefreshToken } from '../utils/refreshToken';

const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** Expo's limits, per request. */
const MAX_MESSAGES = 100;
const MAX_RECEIPTS = 1000;
/** Expo asks senders to wait this long before reading a receipt. */
const RECEIPT_DELAY_MS = 15 * 60_000;
/** Receipts waiting to be read. Past this the oldest are dropped. */
const MAX_WAITING = 20_000;
const TIMEOUT_MS = 15_000;
/** Title, body and data together must stay under 4 KB, in bytes. Devanagari is
 *  three bytes a letter, so these are well inside it. */
const TITLE_MAX = 120;
const BODY_MAX = 500;
/** "Your order is on the way" is no use a week later. */
const TTL_SECONDS = 24 * 60 * 60;

/** The app creates an Android channel with each of these ids (lib/push). A
 *  push naming a channel the phone does not have is not shown at all. */
export type PushChannel = 'updates' | 'offers';

export interface PushMessage {
  token: string;
  title: string;
  body: string;
  channel: PushChannel;
  data?: Record<string, unknown>;
}

const TOKEN_SHAPE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/;
export const isPushToken = (v: string) => TOKEN_SHAPE.test(v);

const clip = (s: string, max: number) => {
  const letters = Array.from(s); // by letter, so an emoji is never cut in half
  return letters.length <= max ? s : `${letters.slice(0, max - 1).join('')}…`;
};

// ---------------------------------------------------------------------------
// The phone
// ---------------------------------------------------------------------------

/**
 * This account is signed in on this phone. Takes the phone from whoever was
 * signed in on it before: two people share a phone, and the second must not
 * go on receiving the first one's deals.
 *
 * `session` is the refresh token the phone holds, and it must be the account's
 * current one. An access token is not enough: it outlives its session by five
 * minutes, in which an old phone could put itself back after the account had
 * moved to a new one, or after a support reset or a suspension.
 */
export async function registerPhone(userId: string, token: string, session: string): Promise<void> {
  if (!isPushToken(token)) throw new ApiError(400, 'That is not a push token');

  for (let attempt = 0; ; attempt++) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.user.updateMany({
          where: { pushToken: token, id: { not: userId } },
          data: { pushToken: null },
        });
        const claimed = await tx.user.updateMany({
          where: { id: userId, suspended: false, refreshToken: hashRefreshToken(session) },
          data: { pushToken: token },
        });
        // Thrown in here so the clearing above is undone too. A refused claim
        // must not silence whoever has the phone now.
        if (claimed.count === 0) throw new ApiError(401, 'Sign in again to turn on notifications');
      });
      return;
    } catch (err) {
      // Two accounts claiming one phone at the same instant. The loser goes
      // round again and takes it from the winner, as if it had come second.
      const clash = err instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(err.code);
      if (!clash || attempt >= 2) throw err;
    }
  }
}

/**
 * Signed out on this phone. NEEDS NO SESSION, because the usual reason to call
 * it is that the session is gone, and a phone that could not say so would go on
 * showing that account's deals on its lock screen. Naming both the phone and
 * the account is the proof, and all it can do is stop alerts. It also means a
 * late call for the last person cannot silence the next one.
 */
export async function forgetPhone(userId: string, token: string): Promise<void> {
  await prisma.user.updateMany({ where: { id: userId, pushToken: token }, data: { pushToken: null } });
}

/** Turn either kind on or off. Turning offers on is consent, so it is dated. */
export async function setPushPreferences(userId: string, input: { updates?: boolean; offers?: boolean }) {
  const select = { pushUpdates: true, pushOffers: true } as const;
  if (input.updates !== undefined) {
    await prisma.user.update({ where: { id: userId }, data: { pushUpdates: input.updates } });
  }
  // Conditional, so saying yes twice keeps the date they first said it.
  if (input.offers === true) {
    await prisma.user.updateMany({
      where: { id: userId, pushOffers: false },
      data: { pushOffers: true, pushOffersAt: new Date() },
    });
  } else if (input.offers === false) {
    await prisma.user.update({ where: { id: userId }, data: { pushOffers: false, pushOffersAt: null } });
  }
  return prisma.user.findUniqueOrThrow({ where: { id: userId }, select });
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** A bell notification, on the phone too, if they have one and want it. */
export async function pushToUser(n: { id: string; userId: string; type: string; title: string; message: string }) {
  try {
    const user = await prisma.user.findFirst({
      where: { id: n.userId, suspended: false, pushUpdates: true, pushToken: { not: null } },
      select: { pushToken: true },
    });
    if (!user?.pushToken) return;
    await sendPushes([{
      token: user.pushToken,
      title: n.title,
      body: n.message,
      channel: 'updates',
      data: { notificationId: n.id, type: n.type, userId: n.userId },
    }]);
  } catch (err) {
    console.error('[push] could not send', { notificationId: n.id, error: err instanceof Error ? err.message : String(err) });
  }
}

interface Ticket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

const waiting: { id: string; token: string; at: number }[] = [];

/** Send any number of messages. Failures are logged, never thrown. */
export async function sendPushes(messages: PushMessage[]): Promise<void> {
  for (let i = 0; i < messages.length; i += MAX_MESSAGES) {
    const batch = messages.slice(i, i + MAX_MESSAGES);
    try {
      const tickets = await post<Ticket[]>(SEND_URL, batch.map((m) => ({
        to: m.token,
        title: clip(m.title, TITLE_MAX),
        body: clip(m.body, BODY_MAX),
        data: m.data ?? {},
        channelId: m.channel,
        sound: 'default',
        priority: m.channel === 'updates' ? 'high' : 'default',
        ttl: TTL_SECONDS,
      })));
      // Tickets come back in the order the messages went.
      await Promise.all(batch.map((m, n) => settle(tickets?.[n], m.token)));
    } catch (err) {
      console.error('[push] batch failed', { size: batch.length, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

async function settle(ticket: Ticket | undefined, token: string) {
  if (!ticket) return;
  if (ticket.status === 'ok') {
    if (ticket.id) waiting.push({ id: ticket.id, token, at: Date.now() });
    if (waiting.length > MAX_WAITING) waiting.splice(0, waiting.length - MAX_WAITING);
    return;
  }
  await refused(ticket, token);
}

async function refused(t: Ticket, token: string) {
  if (t.details?.error === 'DeviceNotRegistered') {
    // The app was removed, or its notifications were switched off for good.
    await prisma.user.updateMany({ where: { pushToken: token }, data: { pushToken: null } });
    return;
  }
  // InvalidCredentials here means the Firebase key in Expo is missing or wrong,
  // which stops every phone at once. Never the token: it is an address.
  console.error('[push] refused', { error: t.details?.error ?? 'unknown', message: t.message });
}

/**
 * Read what became of pushes sent a while ago. A ticket only says Expo took
 * the message; the receipt is where Google's answer turns up. Held in memory,
 * so a restart skips some: the next push to a dead phone finds it out again.
 */
export async function checkReceipts(now = Date.now()): Promise<void> {
  const due: typeof waiting = [];
  while (waiting.length > 0 && now - waiting[0].at >= RECEIPT_DELAY_MS) due.push(waiting.shift()!);
  for (let i = 0; i < due.length; i += MAX_RECEIPTS) {
    const batch = due.slice(i, i + MAX_RECEIPTS);
    try {
      const receipts = await post<Record<string, Ticket>>(RECEIPTS_URL, { ids: batch.map((b) => b.id) });
      for (const { id, token } of batch) {
        const r = receipts?.[id];
        if (r?.status === 'error') await refused(r, token);
      }
    } catch (err) {
      console.error('[push] receipts failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }
}

// Asked to slow down, or Expo is having trouble: wait and try again, twice. A
// timeout is NOT retried, because the first one may have arrived, and an offer
// that buzzes twice is worse than one that did not.
async function post<T>(url: string, body: unknown): Promise<T | undefined> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(config.expoAccessToken && { authorization: `Bearer ${config.expoAccessToken}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return ((await res.json()) as { data?: T }).data;
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1000 * 3 ** attempt));
      continue;
    }
    throw new Error(`Expo answered ${res.status}`);
  }
}
