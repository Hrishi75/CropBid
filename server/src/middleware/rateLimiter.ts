// =============================================================================
// Rate Limiters — express-rate-limit middleware
// =============================================================================
// Two limiters mounted in app.ts:
//   - apiLimiter:  broad per-IP cap on all endpoints (anti-abuse)
//   - authLimiter: strict cap on login/signup/refresh, keyed by (ip + account)
//                  so attackers can't dodge it by rotating IPs or enumerate
//                  accounts from one IP. See keyGenerator below for the fallback
//                  when req.ip is unavailable.
// =============================================================================

import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import { normalizePhone } from '../services/auth.service';

// The account portion of the auth limiter key, as ":<account>" (or "" when the
// body names none, leaving an IP-only bucket).
//
// This MUST agree with how auth.controller reads the body, or per-account
// locking silently degrades to per-IP: login sends { identifier }, signup sends
// { phone, email? }, buyer OTP verification sends { pendingId }, and older
// mobile builds still send { email }. Reading only one of those is how this
// regressed when phone became the login identifier.
//
// pendingId is the account-to-be for a buyer part-way through email
// verification. Without it, /signup/verify and /signup/resend would share one
// IP-only bucket — and on Indian mobile networks a single CGNAT address fronts
// thousands of users, so one person's typos would lock out strangers.
//
// Phones are keyed on their normalized form for the same reason login looks
// them up that way (see normalizePhone) — otherwise "+91 98765 43210" and
// "+919876543210" are two buckets for one account, and an attacker just varies
// the punctuation to multiply their attempts.
export function accountKey(body: unknown): string {
  const b = body as {
    identifier?: unknown;
    email?: unknown;
    phone?: unknown;
    pendingId?: unknown;
  } | undefined;

  // pendingId is already an opaque unique id, so it is keyed verbatim and
  // BEFORE the phone/email arms: it must not reach normalizePhone, which would
  // strip a UUID down to its digits and throw away most of its entropy.
  if (typeof b?.pendingId === 'string' && b.pendingId.trim()) {
    return `:${b.pendingId.trim()}`;
  }

  const raw = b?.identifier ?? b?.email ?? b?.phone;
  if (typeof raw !== 'string') return '';

  const trimmed = raw.trim();
  if (!trimmed) return '';

  // An "@" means it's an email — normalizePhone would reduce "a1@x.com" to its
  // stray digits and collide unrelated addresses into one bucket.
  if (trimmed.includes('@')) return `:${trimmed.toLowerCase()}`;

  return `:${normalizePhone(trimmed) || trimmed.toLowerCase()}`;
}

// Global API rate limiter — prevents abuse across all endpoints
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,     // 1 minute
  max: 100,                 // 100 requests per minute per IP
  standardHeaders: true,    // Return rate limit info in headers
  legacyHeaders: false,
  message: { error: true, message: 'Too many requests, please try again later' },
});

// The payment provider's webhook, on its own budget. Every event comes from a
// handful of the provider's addresses, so on apiLimiter's 100 a minute a burst
// of payments (or of retries after a deploy) was refused as abuse. Still
// capped: each request costs a signature check before we know who sent it.
export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: true, message: 'Too many requests, please try again later' },
});

// Voice note limiter — every request past this one costs money.
//
// The global apiLimiter's 100/min is an anti-abuse ceiling for cheap endpoints;
// for a metered speech API it is far too loose. Six a minute is more than any
// farmer dictating a listing will ever need (each clip is up to 25 seconds, so
// six is most of the minute spent talking) and it caps the burst a compromised
// account can produce while services/voice.service.ts's daily counter catches
// the slow drain.
//
// Keyed by (ip + user) for the reason spelled out above accountKey: a single
// CGNAT address fronts thousands of users on Indian mobile networks, so an
// IP-only bucket would let one heavy user throttle a whole town. Falls back to
// IP-only if this somehow runs unauthenticated.
export const voiceLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const ip = ipKeyGenerator(rawIp);
    const userId = (req as { user?: { userId?: string } }).user?.userId;
    return userId ? `${ip}:${userId}` : ip;
  },
  message: {
    error: true,
    message: 'Too many voice notes in a row — wait a minute and try again.',
  },
});

// The enquiry limiter's key: the ACCOUNT, and nothing else.
//
// An enquiry is the one request that hands over a shop's phone number, and the
// public catalogue lists every product id, so what is being rationed is how
// many numbers one account may collect. Adding the IP, as voiceLimiter does,
// would give a fresh allowance to anyone who switched from wifi to mobile data.
// The prefixes keep an account id from ever sharing a bucket with an address.
// Falls back to the address only if this somehow runs unauthenticated.
export function enquiryKey(req: {
  ip?: string;
  socket?: { remoteAddress?: string };
  user?: { userId?: string };
}): string {
  const userId = req.user?.userId;
  if (userId) return `user:${userId}`;
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return `ip:${ipKeyGenerator(rawIp)}`;
}

// Enquiry limiter: mounted after authenticate on POST /agri-inputs/:id/enquiry.
//
// Twenty a day is more products than a farmer pricing a season's inputs asks
// about in one day, and it turns walking the catalogue from one request loop
// into days of a single account's allowance. The once-per-product index on
// AgriInputEnquiry is a separate guard against a separate harm: it stops one
// account filling the lead table, not collecting numbers.
export const enquiryLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => enquiryKey(req),
  message: {
    error: true,
    message: 'You have sent a lot of enquiries today. Please try again tomorrow.',
  },
});

// The same allowance for /equipment, which had no limit at all: one signed-in
// account could enquire on every machine in turn and leave with every dealer's
// phone number (CLAUDE.md section 10).
//
// ITS OWN INSTANCE ON PURPOSE, not enquiryLimiter mounted twice. Every
// rateLimit() call carries its own store, so sharing one would make this a
// single twenty-a-day budget across both catalogues: a farmer who priced
// twenty seed packets in the morning could not then ask about hiring a
// tractor. What is rationed is how much of ONE catalogue an account can
// collect, and each catalogue is a separate thing to collect.
export const equipmentEnquiryLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => enquiryKey(req),
  message: {
    error: true,
    message: 'You have sent a lot of enquiries today. Please try again tomorrow.',
  },
});

// Strict auth rate limiter — prevents brute force on login/signup/refresh.
// Keys by (ip + account) when the body names an account so an attacker cannot
// rotate IPs to bypass per-account locking, and cannot enumerate accounts
// from a single IP either. Falls back to IP-only on routes that name none.
//
// Keeping a session alive is NOT an attempt: /refresh, /me and /logout are
// skipped here and left to apiLimiter. A refresh runs on every page load and
// every few minutes in every open tab, and it names no account, so it fell into
// the IP-only bucket: 15 a quarter-hour shared by every user behind one address
// (one office, or a mobile carrier's NAT, which is most of India). Past that the
// refresh came back 429 and the client signed the user out. None of the three
// can be used to guess a credential: refresh needs a signed token, and the
// other two need a valid access token.
export const SESSION_ROUTES = new Set(['/refresh', '/me', '/logout']);
export const isSessionRoute = (path: string) => SESSION_ROUTES.has(path.replace(/\/+$/, ''));

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  skip: (req) => isSessionRoute(req.path),
  max: 15,                   // 15 attempts per 15 min per (ip, account)
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // req.ip can be undefined when Express has no trust-proxy set and the
    // request arrived without a recognisable forwarded header. Falling back
    // to '' would collapse every such request into one shared bucket, so
    // prefer the raw socket address before giving up.
    const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const ip = ipKeyGenerator(rawIp);
    return `${ip}${accountKey(req.body)}`;
  },
  message: { error: true, message: 'Too many authentication attempts, please try again later' },
});

// -----------------------------------------------------------------------------
// Per-account limits that no change of address gets round
// -----------------------------------------------------------------------------
// authLimiter keys on (ip + account), which stops one address walking many
// accounts but gives every new address a fresh fifteen tries at the SAME
// account. These two key on the account alone, so what is rationed is how many
// guesses one account can take, however many addresses they come from.
//
// The cost is that someone who knows your email or number can use up your
// allowance and keep you out of that one lane for up to an hour. Each lane
// leaves the others open: a password lockout still allows a phone code or
// Google, and a phone-code lockout still allows the password. That trade is
// the reason for the generous numbers.

// The phone number alone, normalized the same way login and phone sign-in
// store it. Deliberately NOT accountKey: that reads `email` before `phone`, and
// /phone/start takes an optional fallback email, so keying on it would let
// anyone vary the email to get a fresh allowance for the same number.
export function phoneKey(body: unknown): string {
  const raw = (body as { phone?: unknown } | undefined)?.phone;
  if (typeof raw !== 'string') return '';
  const phone = normalizePhone(raw.trim());
  return phone.replace(/[^0-9]/g, '') ? `phone:${phone}` : '';
}

// The account login actually checks the password for, and nothing else. It
// MUST read the body the way loginHandler does (identifier, else email, else
// phone). Not accountKey on the raw body: that reads `pendingId` first, which
// login ignores, so a fresh pendingId on every request would have bought a
// fresh allowance against the same identifier.
export function loginKey(body: unknown): string {
  const b = body as { identifier?: unknown; email?: unknown; phone?: unknown } | undefined;
  const raw = b?.identifier ?? b?.email ?? b?.phone;
  return typeof raw === 'string' ? accountKey({ identifier: raw }) : '';
}

// Password sign-in: 30 wrong passwords an hour per account. Only refusals
// count (skipSuccessfulRequests), so somebody who signs in fine many times a
// day is never touched. The same message for an account that exists and one
// that does not, so it reveals nothing.
export const loginAccountLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true,
  skip: (req) => !loginKey(req.body),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `login${loginKey(req.body)}`,
  message: {
    error: true,
    message: 'Too many wrong passwords for this account. Try again in an hour, sign in with a phone code, or reset your password.',
  },
});

// Phone codes: 5 sent an hour per number. Every code carries three guesses,
// and running out deletes the code, after which a fresh one could be asked for
// at once from a new address. Without this a six-digit code fell to whoever
// had enough addresses, and a stranger's phone could be flooded with codes.
// Five an hour is fifteen guesses: about one chance in sixty-six thousand.
export const phoneCodeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  skip: (req) => !phoneKey(req.body),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => phoneKey(req.body),
  message: {
    error: true,
    message: 'Too many codes sent to this number. Try again in an hour, or sign in with your password.',
  },
});
