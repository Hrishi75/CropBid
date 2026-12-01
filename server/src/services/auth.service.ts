// =============================================================================
// Auth Service — Business Logic Layer
// =============================================================================
// WHY SEPARATE SERVICE FROM CONTROLLER?
// The controller handles HTTP (parse body, send response, set cookies).
// The service handles LOGIC (hash password, check uniqueness, create user).
//
// Benefits:
//   1. The service can be reused by Socket.io handlers (no HTTP involved)
//   2. The service is easy to test (no req/res mocking needed)
//   3. Responsibilities are clear: controller = HTTP glue, service = brain
// =============================================================================

import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { Prisma } from '../generated/prisma/client';
import type { PartnerStatus } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { generateTokens, isTokenExpiredError, verifyRefreshToken } from '../utils/jwt';
import { generateResetToken, hashResetToken, resetTokenExpiry } from '../utils/resetToken';
import { hashRefreshToken, refreshTokenMatches } from '../utils/refreshToken';
import { ApiError } from '../utils/ApiError';
import { deletedAccountEmail } from '../utils/deletedAccount';
import { SELLER_UNPAID } from '../utils/sellerUnpaid';
import { assertConsentNotRefused, consentFields, CONSENT_REQUIRED_MESSAGE } from '../utils/consent';
import { recordFailedSignIn } from './securityAlert.service';
import { maskPayoutDetails, maskUserPayoutDetails, parsePayoutDetails, sealPayoutColumns } from './payoutDetails';
import { sendPasswordResetEmail, sendSignupOtpEmail } from './email.service';
import {
  SIGNUP_OTP_MAX_ATTEMPTS,
  SIGNUP_OTP_RESEND_COOLDOWN_MS,
  SIGNUP_OTP_TTL_MS,
  generateSignupOtp,
  signupOtpExpiry,
  signupOtpMatches,
} from '../utils/signupOtp';
import {
  PHONE_OTP_MAX_ATTEMPTS,
  PHONE_OTP_RESEND_COOLDOWN_MS,
  PHONE_OTP_TTL_MS,
  generatePhoneOtp,
  phoneOtpExpiry,
  phoneOtpMatches,
} from '../utils/phoneOtp';
import { OtpDeliveryError, deliverOtp } from './otpDelivery.service';
import { recordAudit } from './audit.service';
import { removeImage } from './imageStorage';
import { config } from '../config';
import { verifyGoogleIdToken } from '../utils/googleIdToken';
import { assertPanMatchesGstin, parseId } from '../utils/businessIds';

// ---------------------------------------------------------------------------
// Phone normalization — the stored/lookup form of a phone number
// ---------------------------------------------------------------------------
// Phone is a unique login identifier, so "+91-98765 43210" and "+919876543210"
// must resolve to the SAME account: strip every separator, keep a leading "+".
// Applied on both write (signup) and read (login) so the two always agree, and
// backfilled over existing rows by the phone_primary_contact migration.
// Indian keyboards type digits in their own script: Devanagari (Hindi,
// Marathi) "९८७६५४३२१०" is a phone number like any other. Converted to 0-9
// first, or the number would be stripped to nothing below. Bengali, Gujarati,
// Gurmukhi, Kannada, Malayalam, Odia, Tamil and Telugu digits too.
const INDIC_DIGIT_ZEROS = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66];
export function toAsciiDigits(value: string): string {
  return value.replace(/[\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const zero = INDIC_DIGIT_ZEROS.find((z) => code >= z && code <= z + 9)!;
    return String(code - zero);
  });
}

export function normalizePhone(phone: string): string {
  const trimmed = toAsciiDigits(phone).trim();
  const digits = trimmed.replace(/[^0-9]/g, '');
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

// ---------------------------------------------------------------------------
// Email normalization — the stored form of an email address
// ---------------------------------------------------------------------------
// Nobody thinks of "Asha@Farm.in" and "asha@farm.in" as two accounts, but
// Postgres does: the unique index and every findUnique compare byte for byte.
// Left alone, one buyer could hold both addresses and neither login nor the
// password-reset link would reliably find the one they meant.
//
// New rows are written lowercase so they are canonical. READS stay
// case-insensitive rather than assuming that: accounts predating this are
// still stored however they were typed, and lowercasing only the lookup would
// lock those people out of their own accounts.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// What a user row looks like on the way out
// ---------------------------------------------------------------------------
// Two jobs, in one place, because both used to be done by hand at every return
// site and a new endpoint only has to forget once.
//
//   1. Nothing that is or stands in for a credential leaves: the password
//      hash, the stored refresh-token digest, the reset token and its expiry,
//      and the Google id an account signs in with.
//   2. The seller's payout details are masked. They belong to the seller and
//      are shown back in a form they can recognise but nobody can use
//      (payoutDetails.ts). The unmasked columns leave the server through
//      exactly one endpoint, the audited admin one.
function safeUser<T extends Record<string, any>>(user: T) {
  const {
    password: _,
    refreshToken: __,
    passwordResetToken: ___,
    passwordResetExpires: ____,
    googleId: _____,
    ...rest
  } = user;
  // Whether Google signs this account in, as a boolean: the id itself stays
  // here. The website reads it to ask a Google account for a phone number.
  // Only when the row was read with the column, so a narrow select never
  // reports false for an account that is linked.
  const google = 'googleId' in user ? { googleLinked: user.googleId != null } : {};
  return { ...maskUserPayoutDetails(rest), ...google };
}

// What a seller typed, checked and normalised, then encrypted for the
// database. Null when they said nothing about payout.
function sealedPayout(input: Parameters<typeof parsePayoutDetails>[0]) {
  const parsed = parsePayoutDetails(input);
  return parsed ? sealPayoutColumns(parsed) : null;
}

// ---------------------------------------------------------------------------
// Signup — Create a new user account
// ---------------------------------------------------------------------------
interface SignupInput {
  name: string;
  email?: string;
  password: string;
  role: 'FARMER' | 'BUYER' | 'CONSUMER';
  /** Optional since sign-up takes an email OR a phone. Buyers still need both. */
  phone?: string;
  country?: string;
  currency?: 'INR' | 'USD' | 'EUR' | 'GBP';
  language?: UserLanguage;
  /** The sign-up tickbox (utils/consent.ts). Absent on old app builds. */
  consent?: boolean;
}

// The three languages the UI actually offers. Mirrors the Language enum in
// schema.prisma — widen both together, and remember the enum needs its own
// standalone migration (Postgres won't let ALTER TYPE ... ADD VALUE be used in
// the same transaction that adds it).
export type UserLanguage = 'EN' | 'HI' | 'MR';

// One account per phone and one per email. An account signs up with either or
// both, and whichever it gives must be free. Shared by the direct signup path
// and the buyer OTP path, which checks twice: once before emailing a code (so
// we never send one to an address that already has an account) and again at
// verification, because ten minutes is long enough for someone else to have
// taken the number.
async function assertIdentifiersFree(phone?: string, email?: string): Promise<void> {
  if (phone) {
    const existingPhone = await prisma.user.findUnique({ where: { phone } });
    if (existingPhone) {
      throw new ApiError(409, 'An account with this phone number already exists');
    }
  }

  if (email) {
    // Case-insensitive so a lowercase signup still collides with an older
    // mixed-case row; the unique index catches the new-against-new race.
    const existingEmail = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (existingEmail) {
      throw new ApiError(409, 'An account with this email already exists');
    }
  }
}

// Create the row and issue the session. The password arrives already hashed:
// the buyer path hashes at the start of the flow so plaintext never reaches
// PendingSignup, and this stays the single place that writes a User.
async function createUserAndIssueTokens(data: {
  name: string;
  email: string | null;
  hashedPassword: string;
  role: SignupInput['role'];
  phone: string | null;
  country?: string;
  currency?: SignupInput['currency'];
  language?: SignupInput['language'];
  consent?: boolean;
}, db: Prisma.TransactionClient = prisma) {
  // Two concurrent signups can both pass the pre-check above; the unique index
  // decides the race, so map the loser's P2002 to the same 409 instead of
  // letting it surface as a 500.
  const user = await db.user
    .create({
      data: {
        name: data.name,
        email: data.email,
        password: data.hashedPassword,
        role: data.role,
        phone: data.phone,
        country: data.country || 'India',
        currency: data.currency || 'INR',
        language: data.language || 'EN',
        ...consentFields(data.consent),
      },
      include: {
        farmerProfile: true,
        buyerProfile: true,
      },
    })
    .catch((err) => {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // meta.target names the offending columns (or the index, depending on
        // the connector) — report whichever unique field lost the race.
        const target = err.meta?.target;
        const targetStr = Array.isArray(target) ? target.join(',') : String(target ?? '');
        if (targetStr.includes('phone')) {
          throw new ApiError(409, 'An account with this phone number already exists');
        }
        if (targetStr.includes('email')) {
          throw new ApiError(409, 'An account with this email already exists');
        }
      }
      throw err;
    });

  const tokens = generateTokens(user.id, user.role);

  // Save the refresh token so we can invalidate it on logout (set to null).
  await db.user.update({
    where: { id: user.id },
    // The HASH, never the token: see utils/refreshToken.
    data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
  });

  // Return user data WITHOUT password or any token material.
  const userWithoutSensitiveData = safeUser(user);

  return {
    user: userWithoutSensitiveData,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  };
}

// Every account made here is a shopper, whatever the caller asks for. Selling
// and buying at volume are applied for afterwards from inside that account,
// and a reviewer's approval is the only thing that grants either role
// (CLAUDE.md section 4). App builds from before that rule still send a role
// from their old picker; it is not read.
export async function signup(input: Omit<SignupInput, 'role'>) {
  const email = input.email ? normalizeEmail(input.email) || undefined : undefined;
  const phone = input.phone ? normalizePhone(input.phone) || undefined : undefined;

  // Every account has a mobile number (decided 2026-11-03); email is optional.
  // The controller's schema refuses a missing one first; repeated here so it
  // holds for every caller of the service.
  if (!phone) {
    throw new ApiError(400, 'Enter your mobile number');
  }
  assertConsentNotRefused(input.consent);

  await assertIdentifiersFree(phone, email);

  // Cost factor 12 ≈ 250ms — slow enough to resist brute-force, fast enough
  // not to annoy users. Hashed before the lock below, so it is not held for it.
  const hashedPassword = await bcrypt.hash(input.password, 12);

  // assertIdentifiersFree matches the number exactly as stored. Numbers are
  // kept in whatever form people typed, so 9876543210 here and +919876543210 on
  // another account would be one phone on two accounts: refused on the last
  // ten digits. The check and the create run under the same lock on those ten
  // digits as adding a number later (addPhone), or two sign-ups typing one
  // number two ways could both pass the check before either writes.
  return prisma.$transaction(async (tx) => {
    await lockPhoneDigits(tx, phone);
    if (await phoneHeldElsewhere(phone, '', tx)) {
      throw new ApiError(409, 'An account with this phone number already exists');
    }
    return createUserAndIssueTokens({
      name: input.name,
      email: email || null,
      hashedPassword,
      role: 'CONSUMER',
      phone,
      country: input.country,
      currency: input.currency,
      language: input.language,
      consent: input.consent,
    }, tx);
  });
}

// ---------------------------------------------------------------------------
// Buyer signup, step 1 — park the details and email a code
// ---------------------------------------------------------------------------
// Nothing is written to User here, so a pending signup reserves no email and no
// phone number. That is what stops someone typing a stranger's address and
// locking them out of ever registering it.
export async function startBuyerSignup(input: SignupInput) {
  if (input.role !== 'BUYER') {
    throw new ApiError(400, 'Only buyer accounts use email verification');
  }

  // Buyers cannot be phone-only: this is the address deals and password resets
  // reach them on. The controller's schema rejects it first; repeated here so
  // a blank-ish email can never slip through as an unreachable account.
  const email = input.email ? normalizeEmail(input.email) || undefined : undefined;
  if (!email) {
    throw new ApiError(400, 'Email is required for buyer accounts');
  }

  // PendingSignup.phone is required, and a buyer is reached on it for deals.
  const phone = input.phone ? normalizePhone(input.phone) : '';
  if (!phone) {
    throw new ApiError(400, 'Phone is required for buyer accounts');
  }
  await assertIdentifiersFree(phone, email);

  // Opportunistic sweep — cheap (indexed range delete) and keeps the table from
  // growing without a scheduled job to run it.
  await pruneExpiredPendingSignups();

  const hashedPassword = await bcrypt.hash(input.password, 12);
  const { code, codeHash } = generateSignupOtp();
  const expiresAt = signupOtpExpiry();

  // Upsert on email: retyping the form or asking for another code REPLACES the
  // earlier attempt, so one address never has two live codes.
  const pending = await prisma.pendingSignup.upsert({
    where: { email },
    create: {
      email,
      phone,
      name: input.name,
      password: hashedPassword,
      role: 'BUYER',
      country: input.country || 'India',
      currency: input.currency || 'INR',
      language: input.language || 'EN',
      codeHash,
      expiresAt,
    },
    update: {
      phone,
      name: input.name,
      password: hashedPassword,
      country: input.country || 'India',
      currency: input.currency || 'INR',
      language: input.language || 'EN',
      codeHash,
      expiresAt,
      attempts: 0,
      lastSentAt: new Date(),
    },
  });

  // Unlike the password reset, a failed send is NOT swallowed: the buyer would
  // be staring at a code entry box with nothing to type. Drop the row so the
  // retry starts clean rather than leaving an orphan holding a code nobody has.
  //
  // The cleanup is scoped to OUR codeHash, not just the id. The upsert above
  // keys on email, so two concurrent submissions for the same address share one
  // row — and an unscoped delete here would let a failed send in request A tear
  // out the row belonging to request B, whose buyer already has a working code
  // in their inbox and would be told it had expired. Matching codeHash means we
  // only ever delete a row that still holds the code WE generated.
  try {
    await sendSignupOtpEmail(email, input.name, code, SIGNUP_OTP_TTL_MS / 60_000);
  } catch (err) {
    await prisma.pendingSignup
      .deleteMany({ where: { id: pending.id, codeHash } })
      .catch(() => {});
    throw err;
  }

  return { pendingId: pending.id, email, expiresAt };
}

// ---------------------------------------------------------------------------
// Buyer signup, step 2 — check the code and create the account
// ---------------------------------------------------------------------------
export async function verifyBuyerSignup(input: { pendingId: string; code: string }) {
  const pending = await prisma.pendingSignup.findUnique({
    where: { id: input.pendingId },
  });

  // An unknown id and an expired one are the same thing to the user: the
  // request they were part-way through no longer exists.
  if (!pending || pending.expiresAt.getTime() <= Date.now()) {
    if (pending) {
      await prisma.pendingSignup.delete({ where: { id: pending.id } }).catch(() => {});
    }
    throw new ApiError(400, 'This code has expired. Please start again.');
  }

  if (pending.attempts >= SIGNUP_OTP_MAX_ATTEMPTS) {
    await prisma.pendingSignup.delete({ where: { id: pending.id } }).catch(() => {});
    throw new ApiError(400, 'Too many incorrect codes. Please start again.');
  }

  if (!signupOtpMatches(input.code, pending.codeHash)) {
    const { attempts } = await prisma.pendingSignup.update({
      where: { id: pending.id },
      data: { attempts: { increment: 1 } },
    });
    const left = SIGNUP_OTP_MAX_ATTEMPTS - attempts;
    // Burning the last attempt ends the flow — say so rather than inviting a
    // sixth try that will only be told to start again.
    if (left <= 0) {
      await prisma.pendingSignup.delete({ where: { id: pending.id } }).catch(() => {});
      throw new ApiError(400, 'Too many incorrect codes. Please start again.');
    }
    throw new ApiError(
      400,
      `That code is incorrect. ${left} attempt${left === 1 ? '' : 's'} left.`,
    );
  }

  // ATOMICALLY CONSUME THE ROW BEFORE CREATING ANYTHING.
  //
  // Everything above this point was decided from a row we READ, and that read
  // is stale the instant it returns. Two things go wrong without a conditional
  // consume here:
  //
  //   1. A resend between the read and now rotated codeHash — so the code we
  //      just accepted has been revoked, and validating it against the value we
  //      read would let a dead code create a real, authenticated account.
  //   2. Several verifications racing on the same row would each pass the
  //      attempts check against the same stale count, then each create a user.
  //
  // deleteMany is a single statement, so exactly one caller can match. Matching
  // on codeHash AND attempts means the delete only succeeds if the row is still
  // in precisely the state we validated — if a resend rotated the code or
  // another request already consumed it, count is 0 and we bail out rather than
  // proceeding on a stale decision.
  const consumed = await prisma.pendingSignup.deleteMany({
    where: {
      id: pending.id,
      codeHash: pending.codeHash,
      attempts: { lt: SIGNUP_OTP_MAX_ATTEMPTS },
    },
  });
  if (consumed.count !== 1) {
    throw new ApiError(400, 'This code has expired. Please start again.');
  }

  // Re-check identifiers: the pending row reserved nothing, so someone may have
  // registered this email or phone during the ten minutes the code was live.
  await assertIdentifiersFree(pending.phone, pending.email);

  // The row is already gone (consumed above), so single-use is guaranteed by
  // construction rather than by remembering to clean up after a success. If this
  // throws — say the email was registered in the last ten minutes and
  // assertIdentifiersFree rejected — the pending signup is spent and the buyer
  // must start again. That is the correct outcome: their address genuinely
  // belongs to someone else now, and a fresh start will tell them so at step 1.
  return createUserAndIssueTokens({
    name: pending.name,
    email: pending.email,
    hashedPassword: pending.password, // already bcrypt — never re-hash
    role: 'BUYER',
    phone: pending.phone,
    country: pending.country,
    currency: pending.currency,
    language: pending.language,
  });
}

// ---------------------------------------------------------------------------
// Buyer signup — send the code again
// ---------------------------------------------------------------------------
// Issues a FRESH code rather than resending the old one, so a code sitting in
// an inbox from an abandoned attempt stops working the moment a new one is
// asked for.
export async function resendBuyerSignupOtp(input: { pendingId: string }) {
  const pending = await prisma.pendingSignup.findUnique({
    where: { id: input.pendingId },
  });
  if (!pending) {
    throw new ApiError(400, 'This code has expired. Please start again.');
  }

  const sinceLastSend = Date.now() - pending.lastSentAt.getTime();
  if (sinceLastSend < SIGNUP_OTP_RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((SIGNUP_OTP_RESEND_COOLDOWN_MS - sinceLastSend) / 1000);
    throw new ApiError(429, `Please wait ${wait}s before asking for another code.`);
  }

  const { code, codeHash } = generateSignupOtp();
  const expiresAt = signupOtpExpiry();

  // attempts deliberately NOT reset: resending must not hand an attacker a
  // fresh set of guesses against a code sent to someone else's inbox. Once the
  // cap is hit the flow restarts from scratch with a new pending row.
  await prisma.pendingSignup.update({
    where: { id: pending.id },
    data: { codeHash, expiresAt, lastSentAt: new Date() },
  });

  await sendSignupOtpEmail(
    pending.email,
    pending.name,
    code,
    SIGNUP_OTP_TTL_MS / 60_000,
  );

  return { pendingId: pending.id, email: pending.email, expiresAt };
}

// Expired rows are dead weight — no job runs to clear them, so the start of a
// new signup pays the (indexed, tiny) cost of sweeping them.
export async function pruneExpiredPendingSignups(): Promise<number> {
  const { count } = await prisma.pendingSignup.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });
  return count;
}

// ---------------------------------------------------------------------------
// Login — Verify credentials and issue tokens
// ---------------------------------------------------------------------------
interface LoginInput {
  identifier: string; // phone or email — one field, we match either column
  password: string;
}

export async function login(input: LoginInput) {
  // 1. Find user by phone OR email (include profiles so client knows
  // onboarding status). Both columns are unique, so at most one row matches.
  // The phone arm matches on the normalized form, so however the user typed
  // their number (spaces, dashes, brackets) it still finds their account. An
  // email identifier normalizes to "", which must never become a lookup arm.
  const identifier = input.identifier.trim();
  const asPhone = normalizePhone(identifier);
  const withProfiles = { farmerProfile: true, buyerProfile: true };

  // Exact match first. People capitalise their own address inconsistently and
  // none of them expect that to be a different account, so a miss falls back to
  // a case-insensitive match — but only as a fallback. Rows created before
  // emails were normalized can differ from each other by case alone, and going
  // case-insensitive first would let an arbitrary one of them answer for the
  // address that was actually typed.
  const user =
    (await prisma.user.findFirst({
      where: {
        OR: [
          ...(asPhone.replace('+', '') ? [{ phone: asPhone }] : []),
          { email: identifier },
        ],
      },
      include: withProfiles,
    })) ??
    (await prisma.user.findFirst({
      where: { email: { equals: identifier, mode: 'insensitive' } },
      // Oldest wins, so a repeat login always lands on the same account
      // instead of whichever row the planner happened to return.
      orderBy: { createdAt: 'asc' },
      include: withProfiles,
    }));

  if (!user) {
    // SECURITY: Don't reveal whether the account exists or not
    // "Invalid credentials" for both cases
    //
    // Counted towards the platform-wide burst alert (securityAlert.service):
    // credential stuffing tries numbers that have no account as often as
    // ones that do.
    recordFailedSignIn();
    throw new ApiError(401, 'Invalid phone/email or password');
  }

  // 2. Compare provided password with stored hash.
  //
  // A null password means this account has only ever signed in with a phone
  // code — there is nothing to compare against, and bcrypt.compare would throw
  // on the null. Refuse the password path outright, with the same generic
  // message so an attacker learns nothing about which accounts are passwordless.
  if (!user.password) {
    recordFailedSignIn();
    throw new ApiError(401, 'Invalid phone/email or password');
  }

  const isPasswordValid = await bcrypt.compare(input.password, user.password);

  if (!isPasswordValid) {
    recordFailedSignIn();
    throw new ApiError(401, 'Invalid phone/email or password');
  }

  // Suspended accounts can't start a new session. Checked only after the
  // password is verified so this never leaks which accounts exist.
  if (user.suspended) {
    throw new ApiError(403, 'This account has been suspended. Please contact support.');
  }

  // 3. Generate new tokens
  //
  // An account whose password an admin reset gets a session that can do one
  // thing: choose a new password. The flag rides in the token and the
  // authenticate middleware is what enforces it.
  const tokens = generateTokens(user.id, user.role, user.mustChangePassword, user.passwordResetAt);

  // 4. Save refresh token
  //
  // Conditional on the password still being the one just verified. A support
  // reset committing between the read above and this write would otherwise
  // have its revocation undone by this line, handing a session to somebody
  // whose password had just been taken away, with tokens minted from the state
  // before it. Last writer would win, which for a credential is the wrong rule.
  // Review caught it.
  const claimed = await prisma.user.updateMany({
    where: { id: user.id, password: user.password },
    // The HASH, never the token: see utils/refreshToken.
    data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
  });
  if (claimed.count === 0) {
    // The password changed underneath this sign-in, which is what the one just
    // typed now is: wrong. Same wording as any other failure, so nothing leaks.
    throw new ApiError(401, 'Invalid phone/email or password');
  }

  const userWithoutSensitiveData = safeUser(user);

  return {
    user: userWithoutSensitiveData,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  };
}

// ---------------------------------------------------------------------------
// Refresh — Get new access token using refresh token
// ---------------------------------------------------------------------------
export async function refresh(refreshToken: string, options: { appSession?: boolean } = {}) {
  // 1. Verify the refresh token's signature and expiry
  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch (err) {
    // An EXPIRED refresh token is the inactivity timeout firing — the token was
    // genuine, the user just stopped using the app for longer than the window.
    // Say so, so the login screen can explain why they were signed out.
    if (isTokenExpiredError(err)) {
      if (options.appSession) {
        throw new ApiError(401, 'Your session has expired. Please sign in again.', 'SESSION_IDLE');
      }
      const mins = config.auth.idleTimeoutMinutes;
      throw new ApiError(
        401,
        `Signed out after ${mins} minute${mins === 1 ? '' : 's'} of inactivity. Please sign in again.`,
        'SESSION_IDLE',
      );
    }
    throw new ApiError(401, 'Invalid refresh token');
  }

  // 2. Find the user and check the stored refresh token matches
  // WHY CHECK THE DATABASE? Even if the token's signature is valid,
  // we need to ensure it hasn't been invalidated (by logout)
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    include: {
      farmerProfile: true,
      buyerProfile: true,
    },
  });

  if (!user) {
    throw new ApiError(401, 'Refresh token has been revoked');
  }

  // Check suspension BEFORE the token match: suspending clears the stored
  // refreshToken, so a plain token-mismatch check would return 401 "revoked"
  // first and the suspended user would never see the 403 / its reason.
  if (user.suspended) {
    throw new ApiError(403, 'This account has been suspended. Please contact support.');
  }

  // The stored value is a SHA-256 of the token, so this hashes what was
  // presented and compares digests in constant time. A token from before
  // tokens were hashed no longer matches anything, which signs that session
  // out once: the migration that shipped this cleared those rows for the same
  // reason, so nothing readable is left behind.
  if (!refreshTokenMatches(refreshToken, user.refreshToken)) {
    throw new ApiError(401, 'Refresh token has been revoked');
  }

  // 3. Generate new token pair (token rotation)
  // WHY ROTATE? If an old refresh token is stolen, it becomes useless
  // after the user's next refresh. This limits the window of attack.
  //
  // The password-change flag is read from the row and carried across. Minting
  // without it would make a refresh the way to launder a temporary password
  // into an ordinary session, which is the one thing it must not be.
  //
  // An admin keeps the short window even in the app: a phone left signed in
  // for months should not carry refunds, password resets and payout reads.
  const tokens = generateTokens(
    user.id,
    user.role,
    user.mustChangePassword,
    user.passwordResetAt,
    options.appSession === true && user.role !== 'ADMIN',
  );

  // Conditional on the stored token still being the one matched above. A
  // support reset clears it, and an unconditional write here would put a fresh
  // session back over that revocation. Same reason as the equivalent line in
  // login.
  const rotated = await prisma.user.updateMany({
    where: { id: user.id, refreshToken: user.refreshToken },
    // The HASH, never the token: see utils/refreshToken.
    data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
  });
  if (rotated.count === 0) {
    throw new ApiError(401, 'Refresh token has been revoked');
  }

  const userWithoutSensitiveData = safeUser(user);

  return {
    user: userWithoutSensitiveData,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  };
}

// ---------------------------------------------------------------------------
// Logout — Invalidate refresh token
// ---------------------------------------------------------------------------
export async function logout(userId: string) {
  await prisma.user.update({
    where: { id: userId },
    data: { refreshToken: null },
  });
}

// ---------------------------------------------------------------------------
// Forgot Password — email a single-use reset link
// ---------------------------------------------------------------------------
// SECURITY: This function NEVER reveals whether the email has an account.
// Unknown email → return silently; the endpoint answers the same 200 either
// way, so an attacker can't use it to enumerate registered addresses.
export async function requestPasswordReset(email: string) {
  // Exact first, then case-insensitive — the same order login uses, so the
  // reset link goes to the account that would actually be logged into.
  const typed = email.trim();
  const user =
    (await prisma.user.findUnique({ where: { email: typed } })) ??
    (await prisma.user.findFirst({
      where: { email: { equals: typed, mode: 'insensitive' } },
      orderBy: { createdAt: 'asc' },
    }));
  // Email is optional since phone became the primary contact — an account
  // without one simply can't use the email reset flow.
  if (!user || !user.email) return;

  const { token, tokenHash } = generateResetToken();

  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordResetToken: tokenHash,
      passwordResetExpires: resetTokenExpiry(),
    },
  });

  // The RAW token goes in the link; only its hash is in the database.
  const resetUrl = `${config.clientUrl}/reset-password?token=${token}`;

  // A failed send throws, but the controller swallows it and still answers
  // 200: only real accounts reach this point, so a bubbled 500 would let an
  // attacker distinguish registered emails during an SMTP outage.
  await sendPasswordResetEmail(user.email, user.name, resetUrl);

  await recordAudit({
    actorId: user.id,
    actorRole: user.role,
    action: 'auth.password.reset_requested',
    entityType: 'User',
    entityId: user.id,
  });
}

// ---------------------------------------------------------------------------
// Reset Password — consume the emailed token, set a new password
// ---------------------------------------------------------------------------
export async function resetPassword(token: string, newPassword: string) {
  const tokenHash = hashResetToken(token);

  // Expiry is checked in the query itself — an expired token simply won't match.
  const user = await prisma.user.findFirst({
    where: {
      passwordResetToken: tokenHash,
      passwordResetExpires: { gt: new Date() },
    },
  });

  if (!user) {
    throw new ApiError(400, 'This reset link is invalid or has expired. Please request a new one.');
  }

  const hashedPassword = await bcrypt.hash(newPassword, 12);

  // Conditional on the link still being the one matched above, which a support
  // reset clears. Unconditional, this write would put the emailed password over
  // a temporary one support had just issued and clear the flag with it, undoing
  // a reset made seconds earlier.
  const spent = await prisma.user.updateMany({
    where: { id: user.id, passwordResetToken: tokenHash },
    data: {
      password: hashedPassword,
      // Single-use: clear the token so the link can't be replayed…
      passwordResetToken: null,
      passwordResetExpires: null,
      // …and log out every existing session. If the password was reset because
      // the account was compromised, this evicts the attacker too.
      refreshToken: null,
      // An admin reset may be why they went looking for this link. They have
      // just chosen a password of their own, which is all the flag was waiting
      // for, so leaving it set would make them choose a second one.
      mustChangePassword: false,
      passwordResetAt: null,
    },
  });
  if (spent.count === 0) {
    throw new ApiError(400, 'This reset link is invalid or has expired. Please request a new one.');
  }

  await recordAudit({
    actorId: user.id,
    actorRole: user.role,
    action: 'auth.password.reset_completed',
    entityType: 'User',
    entityId: user.id,
  });
}

// ---------------------------------------------------------------------------
// Change Password — logged-in user rotates their own password
// ---------------------------------------------------------------------------
// Requires the CURRENT password even though the user is authenticated: a
// stolen access token alone must not be enough to lock the real owner out.
// `viaResetSession` is true when the CALLER'S OWN TOKEN says this account owes
// a password change, which only a login or refresh made after the reset mints.
// It is not the same as the flag on the row, and the difference is the whole
// guard: a token issued BEFORE the reset is valid for another five minutes and
// carries no such claim, so reading the row alone would let whoever holds it
// set a password without ever knowing the temporary one. Support resets an
// account precisely when somebody may be holding a session they should not, so
// that is the case this has to survive. Review caught it.
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  viaResetSession = false,
  sessionResetAt?: number,
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  // A phone-only account has no password to prove — this call SETS the first
  // one rather than rotating an existing one. The caller is already
  // authenticated, and the real owner keeps their way in either way, since
  // phone sign-in never stops working.
  //
  // Nor is it demanded of an account an admin has just reset. Two ways into
  // that state and neither is helped by the question: they typed the temporary
  // password to get here, so asking for it again proves nothing, or they came
  // in by phone code and never knew it, which would leave them told to change
  // a password they cannot name. The account is held to the same standard
  // either way, because until this call succeeds the session can do nothing
  // else at all.
  // ...and only for THE reset this session belongs to. A flagged token outlives
  // its own change by up to five minutes, so without comparing the stamp a
  // second reset inside that window would let the old token skip the check
  // again. Review caught that too.
  const forThisReset = user.mustChangePassword
    && viaResetSession
    && user.passwordResetAt != null
    && sessionResetAt === user.passwordResetAt.getTime();

  if (user.password && !forThisReset) {
    const isPasswordValid = await bcrypt.compare(currentPassword, user.password);
    if (!isPasswordValid) {
      throw new ApiError(401, 'Current password is incorrect');
    }
  }

  const hashedPassword = await bcrypt.hash(newPassword, 12);

  // Rotate the session: storing a fresh refresh token invalidates every
  // previously issued one — if the password is being changed because a token
  // was stolen, the thief is evicted, while THIS session stays alive because
  // the controller hands the new pair back to the caller.
  //
  // Minted WITHOUT the password-change flag, and the column is cleared below:
  // this is the one call that ends that state, which is what makes the
  // temporary password an admin read out good for exactly one sign-in.
  const tokens = generateTokens(user.id, user.role);

  // Also clear any pending reset token — the user just proved they know the
  // password, so an older "forgot password" link shouldn't stay live.
  // Conditional on the password still being the one proved above. A support
  // reset committing in between would otherwise be undone here: this write
  // would replace the temporary password, clear the flag and hand back a
  // session, all decided before the reset existed.
  const changed = await prisma.user.updateMany({
    where: { id: userId, password: user.password },
    data: {
      password: hashedPassword,
      refreshToken: hashRefreshToken(tokens.refreshToken),
      passwordResetToken: null,
      passwordResetExpires: null,
      mustChangePassword: false,
      passwordResetAt: null,
    },
  });
  if (changed.count === 0) {
    throw new ApiError(409, 'Your password changed while this was in flight. Sign in again.');
  }

  await recordAudit({
    actorId: user.id,
    actorRole: user.role,
    action: 'auth.password.changed',
    entityType: 'User',
    entityId: user.id,
  });

  return tokens;
}

// ---------------------------------------------------------------------------
// Delete Account — the user erases themselves
// ---------------------------------------------------------------------------
// Requires the CURRENT password even though the caller is authenticated — a
// stolen access token alone must not be enough to destroy an account (same
// reasoning as changePassword).
//
// Deletion is refused while any deal still has money in flight (awaiting
// payment / escrow): the counterparty's deal must settle or refund first. It is
// refused for a seller with a released deal nobody has recorded paying, too:
// we still owe them, and deleting the account erases where to send it. An admin
// recording that payment, or that nothing was owed (Admin, Money), clears it.
//
// Transactions are immutable financial records whose listing/bid/farmer/buyer
// FKs deliberately do NOT cascade, so there are two shapes:
//   - never transacted → hard-delete the user row; profiles, agent config,
//     bids, and notifications cascade with it.
//   - has settled deals or wallet history → the rows a Transaction or wallet
//     entry points at survive, but every personal field and credential is
//     scrubbed: the user becomes an anonymous shell ("Deleted account",
//     unusable email, scrambled password, all sessions revoked), transacted
//     listings leave the market (EXPIRED), and the buyer profile,
//     notifications, bank and licence details, saved addresses, the delivery
//     addresses copied onto bids and shipments, enquiries and free-text
//     messages are removed. Open requests are closed and stop repeating.
//     This is the DPDP right to erasure, so a new column holding personal
//     data belongs in this list the day it is added.
// Either way, untransacted listings and bids go first — they cascade the
// bids/negotiations hanging off them, which also frees the agent config's
// negotiation references so it can cascade (or be safely switched off).
function sellerStillDue() {
  return new ApiError(
    409,
    'We may still owe you for a finished sale. Write to info@cropbid.in to have it settled, then delete your account.',
    'SELLER_PAYMENT_DUE',
  );
}

function dealsInFlight() {
  return new ApiError(
    409,
    'You have deals with money still in escrow. Settle or refund them first, then delete your account.',
  );
}

function walletNotEmpty(balance: number) {
  return new ApiError(
    409,
    `You have ₹${balance.toLocaleString('en-IN')} of credits in your wallet. Write to info@cropbid.in to have it returned, then delete your account.`,
  );
}

export async function deleteAccount(userId: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { farmerProfile: true },
  });
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  // The platform must never orphan itself of its admins.
  if (user.role === 'ADMIN') {
    throw new ApiError(403, 'Admin accounts cannot be deleted from the app');
  }

  // Deleting an account is irreversible, so it needs proof beyond a live
  // session. A phone-only account has no password to check, and accepting the
  // access token alone would let a stolen one destroy the account — so ask
  // them to set a password first (change-password does that in one step).
  if (!user.password) {
    throw new ApiError(
      400,
      'Set a password before deleting your account — it is how we confirm the request is really you.',
    );
  }

  const isPasswordValid = await bcrypt.compare(password, user.password);
  if (!isPasswordValid) {
    throw new ApiError(401, 'Password is incorrect');
  }

  // A supply contract cascades with either party, so deleting the account
  // would end the other side's agreement without a word, and anonymising it
  // would keep making batches for nobody. Ending it is one button.
  const liveContracts = await prisma.supplyContract.count({
    where: { OR: [{ buyerId: userId }, { farmerId: userId }], status: { in: ['PROPOSED', 'ACTIVE'] } },
  });
  if (liveContracts > 0) {
    throw new ApiError(
      409,
      'You have a supply contract proposed or running. End it from Contracts first, then delete your account.',
    );
  }

  const inFlight: Prisma.TransactionWhereInput = {
    OR: [{ farmerId: userId }, { buyerId: userId }],
    paymentStatus: { in: ['AWAITING_PAYMENT', 'ESCROW'] },
  };
  const stillDue: Prisma.TransactionWhereInput = { farmerId: userId, ...SELLER_UNPAID };
  if ((await prisma.transaction.count({ where: inFlight })) > 0) throw dealsInFlight();

  const settledDeals = await prisma.transaction.count({
    where: { OR: [{ farmerId: userId }, { buyerId: userId }] },
  });
  // A wallet that has ever moved is money they paid us, and its entries
  // cascade with the user row. Like a settled deal, it is a record we must
  // keep, so it sends the account down the anonymising path instead.
  const walletHistory = await prisma.walletEntry.count({ where: { wallet: { userId } } });
  const mustKeepRecordsBefore = settledDeals > 0 || walletHistory > 0;
  if ((await prisma.transaction.count({ where: stillDue })) > 0) throw sellerStillDue();

  // Credits still in the wallet are their money. Anonymising would leave it
  // there with no way left to sign in and spend it, and returning it is a
  // manual transfer (CLAUDE.md §6), so the delete waits until it is settled.
  // Checked again inside the transaction, under the wallet lock, so a top-up
  // landing in between cannot slip past.
  const wallet = await prisma.wallet.findUnique({ where: { userId }, select: { balance: true } });
  if (wallet && wallet.balance > 0) throw walletNotEmpty(wallet.balance);

  // Upload paths of the listings about to be hard-deleted — cleaned from
  // storage after the commit. Transacted listings keep their images (the
  // transaction detail page still renders them).
  const removableListingImages = user.farmerProfile
    ? (
        await prisma.listing.findMany({
          where: { farmerId: user.farmerProfile.id, transactions: { none: {} } },
          select: { images: true },
        })
      ).flatMap((l) => l.images)
    : [];

  const scrambledPassword = await bcrypt.hash(randomUUID(), 12);

  const anonymized = await prisma.$transaction(async (tx) => {
    // The user row first. A first top-up creates the wallet, and a new deal
    // its transaction, both with a foreign key to this row, so both wait on
    // this lock: there may be no wallet row yet for the lock below to hold.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    // The same lock applyEntry takes, so a top-up either commits before this
    // read (and the delete is refused) or waits until the account is gone.
    const [locked] = await tx.$queryRaw<{ balance: number }[]>`
      SELECT balance FROM "Wallet" WHERE "userId" = ${userId} FOR UPDATE`;
    if (locked && locked.balance > 0) throw walletNotEmpty(locked.balance);
    // Both again under the locks. A deal moves from unpaid, to paid, to
    // released and owed, and every one of those stops the delete, so one moving
    // while we look is still caught. A new deal waits on the account's lock.
    if ((await tx.transaction.count({ where: inFlight })) > 0) throw dealsInFlight();
    if ((await tx.transaction.count({ where: stillDue })) > 0) throw sellerStillDue();
    // Read again under both locks: a wallet or deal that appeared since the
    // counts above must send the account down the anonymising path, or the
    // hard delete would cascade away the record of money paid in.
    const mustKeepRecords =
      mustKeepRecordsBefore ||
      (await tx.walletEntry.count({ where: { wallet: { userId } } })) > 0 ||
      // A top-up recorded but not credited is money they paid us all the same.
      (await tx.paymentCapture.count({ where: { wallet: { userId } } })) > 0 ||
      (await tx.transaction.count({ where: { OR: [{ farmerId: userId }, { buyerId: userId }] } })) > 0;

    if (user.farmerProfile) {
      // Never-transacted lots can go; sold lots are pinned by Transaction FKs,
      // so they stay but leave the market.
      await tx.listing.deleteMany({
        where: { farmerId: user.farmerProfile.id, transactions: { none: {} } },
      });
      await tx.listing.updateMany({
        where: { farmerId: user.farmerProfile.id },
        data: { status: 'EXPIRED' },
      });
    }
    await tx.bid.deleteMany({ where: { buyerId: userId, transaction: null } });

    // Rows keyed by the email or phone rather than by the user, so neither a
    // cascade nor the anonymising update below reaches them.
    const identifiers = [
      ...(user.email ? [{ email: user.email }] : []),
      ...(user.phone ? [{ phone: user.phone }] : []),
    ];
    if (identifiers.length > 0) {
      await tx.phoneChallenge.deleteMany({ where: { OR: identifiers } });
      await tx.pendingSignup.deleteMany({ where: { OR: identifiers } });
    }
    if (user.email) await tx.waitlist.deleteMany({ where: { email: user.email } });

    if (!mustKeepRecords) {
      await tx.user.delete({ where: { id: userId } });
    } else {
      // The farmer profile must survive when transacted listings cascade from
      // it — scrub its sensitive fields instead of deleting the row.
      //
      // THE PAYOUT COLUMNS GO WITH IT. /privacy says bank details are removed
      // when an account is anonymised, and a scrub that missed them would
      // leave a bank account attached to a deal that has no name on it any
      // more, which is the opposite of what anonymising is for.
      if (user.farmerProfile) {
        await tx.farmerProfile.update({
          where: { userId },
          data: {
            bankDetails: Prisma.DbNull,
            payoutUpiId: null,
            payoutAccountName: null,
            payoutAccountNumber: null,
            payoutIfsc: null,
            fpoName: null,
            apmcLicense: null,
            // A shop is known by its name, so the name identifies the
            // person as surely as their own does; the licence numbers and
            // address lead straight back to them too.
            businessName: null,
            address: null,
            fssaiLicense: null,
            gstin: null,
            pan: null,
            farmerId: null,
            certificationBody: null,
            statusNote: null,
          },
        });
      }
      await tx.buyerProfile.deleteMany({ where: { userId } });
      // A credit application is business details shared for one purpose,
      // and the account it was for is going.
      await tx.creditApplication.deleteMany({ where: { userId } });
      // Negotiations on settled deals may still reference the agent config —
      // switch it off instead of deleting.
      await tx.agentConfig.updateMany({
        where: { userId },
        data: { active: false, autoNegotiate: false },
      });
      await tx.notification.deleteMany({ where: { userId } });

      // EVERYTHING BELOW IS PERSONAL DATA THAT SURVIVED ON A KEPT RECORD.
      // Anonymising is only anonymous if no row still leads back to them.
      //
      // Their saved addresses: a cascade on a hard delete, but nothing here.
      await tx.address.deleteMany({ where: { userId } });
      // The delivery address and phone they gave at checkout, copied onto
      // every bid they placed, including the ones a settled deal keeps.
      await tx.bid.updateMany({
        where: { buyerId: userId },
        data: { deliveryAddress: null, contactPhone: null },
      });
      // A shipment copies the pickup and drop addresses as text. The deal
      // keeps its shipment; the end that was theirs loses the address.
      const removed = 'Removed when the account was deleted';
      await tx.shipment.updateMany({
        where: { transaction: { buyerId: userId } },
        data: { deliveryLocation: removed },
      });
      await tx.shipment.updateMany({
        where: { transaction: { farmerId: userId } },
        data: { pickupLocation: removed },
      });
      // Leads to a dealer or input shop are not records anyone must keep,
      // and the message on them is free text that often holds a number.
      await tx.equipmentEnquiry.deleteMany({ where: { userId } });
      await tx.agriInputEnquiry.deleteMany({ where: { userId } });
      // Their open requests leave the demand board and stop repeating, and
      // the offers waiting on them end, as a withdrawal does. Without this a
      // deleted account's weekly order went on posting itself.
      await tx.requirementOffer.updateMany({
        where: { requirement: { buyerId: userId, status: 'OPEN' }, status: { in: ['PENDING', 'COUNTERED'] } },
        data: { status: 'EXPIRED', respondedAt: new Date() },
      });
      await tx.buyerRequirement.updateMany({
        where: { buyerId: userId, status: 'OPEN' },
        data: { status: 'CLOSED' },
      });
      await tx.buyerRequirement.updateMany({
        where: { buyerId: userId },
        // The delivery place is where they live or work. Both columns are
        // required, so they are overwritten rather than cleared.
        data: {
          nextRepeatAt: null, description: null, descriptionEn: null, descriptionHi: null, descriptionMr: null,
          deliveryLocation: removed, deliveryState: removed,
        },
      });
      // Their own offers on other people's requests: live ones are pulled,
      // and every message they wrote goes.
      await tx.requirementOffer.updateMany({
        where: { farmerId: userId, status: { in: ['PENDING', 'COUNTERED'] } },
        data: { status: 'WITHDRAWN', respondedAt: new Date() },
      });
      await tx.requirementOffer.updateMany({ where: { farmerId: userId }, data: { message: null } });

      await tx.user.update({
        where: { id: userId },
        data: {
          name: 'Deleted account',
          email: deletedAccountEmail(userId),
          password: scrambledPassword,
          phone: null,
          location: null,
          avatar: null,
          refreshToken: null,
          passwordResetToken: null,
          passwordResetExpires: null,
          mustChangePassword: false,
          passwordResetAt: null,
          // A login like the rest. Left in place, the person's Google account
          // would still sign in to the shell of the account they deleted.
          googleId: null,
        },
      });
    }
    return mustKeepRecords;
  });

  // Best-effort upload cleanup — removeImage never throws.
  if (user.avatar) void removeImage(user.avatar);
  for (const img of removableListingImages) void removeImage(img);

  await recordAudit({
    actorId: userId,
    actorRole: user.role,
    action: 'auth.account.deleted',
    entityType: 'User',
    entityId: userId,
    metadata: { anonymized },
  });
}

// ---------------------------------------------------------------------------
// Update Avatar — persist the path of a photo uploaded via POST /me/avatar
// ---------------------------------------------------------------------------
// The upload middleware has already validated, squared, and stored the image;
// this just points the user at it. Returns the same shape as getCurrentUser.

// Replaced avatars stay publicly accessible (and accumulate) forever unless
// deleted — removeImage handles both backends (local uploads/ and Cloudinary).

export async function updateAvatar(userId: string, avatarPath: string) {
  const previous = await prisma.user.findUnique({
    where: { id: userId },
    select: { avatar: true },
  });

  const user = await prisma.user.update({
    where: { id: userId },
    data: { avatar: avatarPath },
    include: {
      farmerProfile: true,
      buyerProfile: true,
    },
  });

  // DB write succeeded — the old image is orphaned now; clean it up.
  // Fire-and-forget: removeImage never throws.
  if (previous?.avatar && previous.avatar !== avatarPath) {
    void removeImage(previous.avatar);
  }

  const userWithoutSensitiveData = safeUser(user);
  return userWithoutSensitiveData;
}

// ---------------------------------------------------------------------------
// Get Current User — Return full profile data
// ---------------------------------------------------------------------------
export async function getCurrentUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      farmerProfile: true,
      buyerProfile: true,
    },
  });

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const userWithoutSensitiveData = safeUser(user);
  return userWithoutSensitiveData;
}

// ---------------------------------------------------------------------------
// Complete Onboarding — submit a PARTNER APPLICATION (seller or buyer)
// ---------------------------------------------------------------------------
// Since the approval gate landed, "onboarding" no longer activates an account:
// it files an application. The profile row is created with status SUBMITTED
// and the user sees /partner/status — never a dashboard — until an admin
// approves it (admin.service.ts reviewPartnerApplication).
//
// Resubmission uses the same call: when a reviewer sends an application back
// (NEEDS_INFO) or rejects it, the applicant may edit and submit again. Any
// other existing status still 409s, so an approved partner can't overwrite
// their reviewed application through this endpoint.
interface FarmerOnboardingInput {
  sellerType?: 'FARMER' | 'LOCAL_SHOP' | 'WHOLESALER';
  farmSizeAcres?: number;
  cropsGrown?: string[];
  state: string;
  country?: string;
  fpoName?: string;
  apmcLicense?: string;
  organicCertified?: boolean;
  certificationBody?: string;
  businessName?: string;
  shopType?: string;
  address?: string;
  fssaiLicense?: string;
  gstin?: string;
  pan?: string;
  farmerId?: string;
  minOrderValue?: number;
  leadTimeDays?: number;
  // Optional on purpose: a blank payout field is a bad reason to hold up a
  // review, and the seller is asked again when money is actually waiting.
  payoutUpiId?: string;
  payoutAccountName?: string;
  payoutAccountNumber?: string;
  payoutIfsc?: string;
}

interface BuyerOnboardingInput {
  companyName: string;
  companyType: 'PROCESSOR' | 'FMCG' | 'RESTAURANT' | 'EXPORTER' | 'RETAILER' | 'WHOLESALER' | 'SMALL_BUSINESS';
  country?: string;
  taxId?: string;
  pan?: string;
  fssaiLicense?: string;
  iecCode?: string;
  annualProcurementVolume?: string;
  outletCount?: number;
}

// Statuses an applicant is allowed to overwrite with a fresh submission.
// Typed as the enum rather than string[] so it can go straight into a Prisma
// `status: { in: ... }` filter — which is where the check now lives.
const RESUBMITTABLE: PartnerStatus[] = ['NEEDS_INFO', 'REJECTED'];

// What each seller type must provide. Field-level shape is enforced by zod in
// the controller; THIS is the cross-field business rule (which fields matter
// for which type), so it lives with the rest of the domain logic.
function validateSellerApplication(input: FarmerOnboardingInput) {
  const type = input.sellerType || 'FARMER';
  if (type === 'FARMER') {
    if (!input.farmSizeAcres || input.farmSizeAcres <= 0) {
      throw new ApiError(400, 'Farm size is required for a farmer application');
    }
    if (!input.cropsGrown || input.cropsGrown.length === 0) {
      throw new ApiError(400, 'Select at least one crop you grow');
    }
  } else {
    if (!input.businessName?.trim()) {
      throw new ApiError(400, type === 'LOCAL_SHOP' ? 'Shop name is required' : 'Firm name is required');
    }
    if (type === 'LOCAL_SHOP') {
      if (!input.shopType?.trim()) throw new ApiError(400, 'Pick what kind of shop you run');
      if (!input.address?.trim()) throw new ApiError(400, 'Shop address is required');
    }
  }
  // Every seller, a farm included: tax on their sales through the platform
  // is reported against it (s.194O), whatever they sell. A farmer selling
  // their own produce needs no GSTIN and no FSSAI, but does have a PAN.
  const pan = parseId('pan', input.pan, 'Your PAN is required: tax on your sales is reported against it');
  // Food on a consumer shelf needs a licence behind it, non-negotiable.
  const fssaiLicense = parseId(
    'fssai', input.fssaiLicense,
    type === 'LOCAL_SHOP' ? 'FSSAI licence number is required for a food shop' : undefined,
  );
  const gstin = parseId(
    'gstin', input.gstin,
    type === 'WHOLESALER' ? 'GSTIN is required for a wholesale application' : undefined,
  );
  assertPanMatchesGstin(pan, gstin);
  // A farm's AgriStack Farmer ID, optional. Only a farm has one: a shop or a
  // wholesaler that sends one has it dropped rather than filed against a
  // business it does not describe.
  const farmerId = type === 'FARMER' ? parseId('farmerId', input.farmerId) : null;
  return { pan, fssaiLicense, gstin, farmerId };
}

// A buyer is a business, so every one gives a PAN; what else depends on what
// the business does with the produce.
const NEEDS_FSSAI: BuyerOnboardingInput['companyType'][] = ['RESTAURANT', 'PROCESSOR', 'FMCG'];

function validateBuyerApplication(input: BuyerOnboardingInput) {
  const pan = parseId('pan', input.pan, 'Your business PAN is required');
  // taxId is the GSTIN: the column predates India-only and kept its name.
  const gstin = parseId('gstin', input.taxId);
  assertPanMatchesGstin(pan, gstin);
  const fssaiLicense = parseId(
    'fssai', input.fssaiLicense,
    NEEDS_FSSAI.includes(input.companyType)
      ? 'An FSSAI licence number is required for a business that cooks, processes or packs food'
      : undefined,
  );
  const iecCode = parseId(
    'iec', input.iecCode,
    input.companyType === 'EXPORTER' ? 'Your Importer-Exporter Code (IEC) is required to export' : undefined,
  );
  return { pan, taxId: gstin, fssaiLicense, iecCode };
}

// APPLYING, not editing. The role you are applying for cannot also be the
// entry requirement, or only people who already have it can apply — which is
// exactly what kept a signed-in shopper out of the seller form.
//
// CONSUMER is the normal case now: everyone lands on CropBid as a shopper and
// applies from inside that account. FARMER is still allowed so a seller can
// resubmit after NEEDS_INFO. ADMIN and BUYER are refused: a buyer wanting to
// sell needs a decision about one account holding both, not a silent overwrite.
//
// Nothing here grants the role. reviewPartnerApplication does that, on approval.
const CAN_APPLY_AS_SELLER = ['CONSUMER', 'FARMER'];
// A seller may apply as well (FARMER): a local shop buying stock for itself.
// Approval leaves its role alone and only approves the buyer profile, which is
// what lets it act as a buyer (middleware/auth, X-Act-As).
const CAN_APPLY_AS_BUYER = ['CONSUMER', 'BUYER', 'FARMER'];

export async function completeFarmerOnboarding(userId: string, input: FarmerOnboardingInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !CAN_APPLY_AS_SELLER.includes(user.role)) {
    throw new ApiError(403, 'This account cannot submit a seller application');
  }

  const ids = validateSellerApplication(input);

  const data = {
    sellerType: input.sellerType || ('FARMER' as const),
    farmSizeAcres: input.farmSizeAcres ?? null,
    cropsGrown: input.cropsGrown ?? [],
    state: input.state,
    country: input.country || user.country || 'India',
    fpoName: input.fpoName || null,
    apmcLicense: input.apmcLicense || null,
    organicCertified: input.organicCertified || false,
    certificationBody: input.certificationBody || null,
    businessName: input.businessName?.trim() || null,
    shopType: input.shopType || null,
    address: input.address?.trim() || null,
    ...ids,
    minOrderValue: input.minOrderValue ?? null,
    leadTimeDays: input.leadTimeDays ?? null,
    // null when the application said nothing about payout, which leaves
    // whatever is already on file alone. A resubmission is not a reason to
    // wipe an account somebody has already been paid into.
    // Encrypted before it is written (payoutDetails.sealPayoutColumns).
    ...(sealedPayout(input) ?? {}),
  };

  const existing = await prisma.farmerProfile.findUnique({ where: { userId } });

  if (existing) {
    if (!RESUBMITTABLE.includes(existing.status)) {
      throw new ApiError(409, 'Seller application already exists');
    }
    // Conditioned on the status, not just checked against it. An admin
    // reviewing this application at the same moment commits a decision that a
    // plain update-by-userId would silently overwrite, leaving SUBMITTED
    // sitting on top of the reviewer, the audit row and the notification that
    // say otherwise. Losing the race means the decision landed first, and the
    // applicant is told so.
    const claimed = await prisma.farmerProfile.updateMany({
      where: { userId, status: { in: RESUBMITTABLE } },
      data: { ...data, status: 'SUBMITTED', submittedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new ApiError(409, 'Seller application already exists');
    }
    const profile = await prisma.farmerProfile.findUniqueOrThrow({ where: { userId } });
    await recordAudit({
      actorId: userId, actorRole: 'FARMER',
      action: 'partner.application.resubmit',
      entityType: 'FarmerProfile', entityId: profile.id,
      metadata: { sellerType: data.sellerType, previousStatus: existing.status },
    });
    // Masked on the way back for the same reason /auth/me masks: this is the
    // applicant's own screen, and it is also whatever is behind them. The
    // account number they just typed does not need to come back at all.
    return maskPayoutDetails(profile);
  }

  const profile = await prisma.farmerProfile.create({
    data: { userId, ...data },
  });
  await recordAudit({
    actorId: userId, actorRole: 'FARMER',
    action: 'partner.application.submit',
    entityType: 'FarmerProfile', entityId: profile.id,
    metadata: { sellerType: data.sellerType },
  });
  return maskPayoutDetails(profile);
}

// ---------------------------------------------------------------------------
// Update Farmer Profile — edit account + farm details after onboarding
// ---------------------------------------------------------------------------
// Unlike onboarding (which CREATES the profile once), this patches the fields a
// farmer can change later: their contact info on the User row and the farm
// details on the FarmerProfile row. Every field is optional — only the keys the
// client sends are written, so a partial form never clears untouched columns.
interface UpdateFarmerProfileInput {
  name?: string;
  phone?: string | null;
  location?: string | null;
  language?: UserLanguage;
  farmSizeAcres?: number;
  cropsGrown?: string[];
  state?: string;
  payoutUpiId?: string | null;
  payoutAccountName?: string | null;
  payoutAccountNumber?: string | null;
  payoutIfsc?: string | null;
}

export async function updateFarmerProfile(userId: string, input: UpdateFarmerProfileInput) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { farmerProfile: true },
  });

  if (!user) {
    throw new ApiError(404, 'User not found');
  }
  if (user.role !== 'FARMER') {
    throw new ApiError(403, 'Only farmers can update a farmer profile');
  }
  if (!user.farmerProfile) {
    throw new ApiError(400, 'Complete your farmer profile before editing it');
  }

  // Split the payload across the two tables, keeping only the keys present.
  const userData: {
    name?: string;
    phone?: string | null;
    location?: string | null;
    language?: UserLanguage;
  } = {};
  if (input.name !== undefined) userData.name = input.name;
  if (input.phone !== undefined) userData.phone = input.phone;
  if (input.location !== undefined) userData.location = input.location;
  if (input.language !== undefined) userData.language = input.language;

  const profileData: Prisma.FarmerProfileUpdateInput = {};
  if (input.farmSizeAcres !== undefined) profileData.farmSizeAcres = input.farmSizeAcres;
  if (input.cropsGrown !== undefined) profileData.cropsGrown = input.cropsGrown;
  if (input.state !== undefined) profileData.state = input.state;

  // All four columns move together or not at all. They are one account between
  // them, so writing a new UPI id while leaving yesterday's bank account
  // beside it would leave two answers to one question in front of whoever
  // makes the transfer.
  const payout = sealedPayout(input);
  if (payout) Object.assign(profileData, payout);

  // One transaction so the two rows never drift if the second write fails.
  await prisma.$transaction([
    ...(Object.keys(userData).length
      ? [prisma.user.update({ where: { id: userId }, data: userData })]
      : []),
    ...(Object.keys(profileData).length
      ? [prisma.farmerProfile.update({ where: { userId }, data: profileData })]
      : []),
  ]);

  // Return the same shape as GET /me so the client can swap its user in place.
  return getCurrentUser(userId);
}

// ---------------------------------------------------------------------------
// Update Buyer Profile — edit account + company details after onboarding
// ---------------------------------------------------------------------------
// Buyer twin of updateFarmerProfile: patches contact info on the User row and
// company details on the BuyerProfile row. Only keys present in the payload
// are written, so a partial form never clears untouched columns.
interface UpdateBuyerProfileInput {
  name?: string;
  phone?: string | null;
  location?: string | null;
  language?: UserLanguage;
  companyName?: string;
  companyType?: 'PROCESSOR' | 'FMCG' | 'RESTAURANT' | 'EXPORTER' | 'RETAILER';
  taxId?: string | null;
  annualProcurementVolume?: string | null;
}

export async function updateBuyerProfile(userId: string, input: UpdateBuyerProfileInput) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { buyerProfile: true },
  });

  if (!user) {
    throw new ApiError(404, 'User not found');
  }
  // A seller with an approved buyer profile edits it from buying mode.
  if (user.role !== 'BUYER' && !(user.role === 'FARMER' && user.buyerProfile?.status === 'APPROVED')) {
    throw new ApiError(403, 'Only buyers can update a buyer profile');
  }
  if (!user.buyerProfile) {
    throw new ApiError(400, 'Complete your buyer profile before editing it');
  }

  const userData: {
    name?: string;
    phone?: string | null;
    location?: string | null;
    language?: UserLanguage;
  } = {};
  if (input.name !== undefined) userData.name = input.name;
  if (input.phone !== undefined) userData.phone = input.phone;
  if (input.location !== undefined) userData.location = input.location;
  if (input.language !== undefined) userData.language = input.language;

  const profileData: {
    companyName?: string;
    companyType?: 'PROCESSOR' | 'FMCG' | 'RESTAURANT' | 'EXPORTER' | 'RETAILER';
    taxId?: string | null;
    annualProcurementVolume?: string | null;
  } = {};
  if (input.companyName !== undefined) profileData.companyName = input.companyName;
  if (input.companyType !== undefined) profileData.companyType = input.companyType;
  // Checked only when it changes. Settings sends the saved value back on every
  // save, and applications before 2026-10-07 took any tax number (an EIN, a
  // VAT number), so checking an untouched one would stop an older buyer from
  // changing their phone number.
  if (input.taxId !== undefined && (input.taxId?.trim() || null) !== user.buyerProfile.taxId) {
    profileData.taxId = parseId('gstin', input.taxId);
    assertPanMatchesGstin(user.buyerProfile.pan, profileData.taxId);
  }

  // Switching type after approval must not walk round the documents the new
  // type would have been asked for at application: a retailer that becomes a
  // restaurant here was never asked for its FSSAI licence.
  const nextType = input.companyType;
  if (nextType && nextType !== user.buyerProfile.companyType) {
    if (NEEDS_FSSAI.includes(nextType) && !user.buyerProfile.fssaiLicense) {
      throw new ApiError(400, 'A business that cooks, processes or packs food needs an FSSAI licence on file. Write to info@cropbid.in to change your business type');
    }
    if (nextType === 'EXPORTER' && !user.buyerProfile.iecCode) {
      throw new ApiError(400, 'An exporter needs an IEC on file. Write to info@cropbid.in to change your business type');
    }
  }
  if (input.annualProcurementVolume !== undefined) {
    profileData.annualProcurementVolume = input.annualProcurementVolume;
  }

  // One transaction so the two rows never drift if the second write fails.
  await prisma.$transaction([
    ...(Object.keys(userData).length
      ? [prisma.user.update({ where: { id: userId }, data: userData })]
      : []),
    ...(Object.keys(profileData).length
      ? [prisma.buyerProfile.update({ where: { userId }, data: profileData })]
      : []),
  ]);

  return getCurrentUser(userId);
}

// ---------------------------------------------------------------------------
// Update Account Basics — name/phone/location only (used for ADMIN accounts,
// which have no farmer/buyer profile to patch)
// ---------------------------------------------------------------------------
interface UpdateAccountBasicsInput {
  name?: string;
  phone?: string | null;
  location?: string | null;
  language?: UserLanguage;
}

export async function updateAccountBasics(userId: string, input: UpdateAccountBasicsInput) {
  const userData: UpdateAccountBasicsInput = {};
  if (input.name !== undefined) userData.name = input.name;
  if (input.phone !== undefined) userData.phone = input.phone;
  if (input.location !== undefined) userData.location = input.location;
  if (input.language !== undefined) userData.language = input.language;

  if (Object.keys(userData).length) {
    await prisma.user.update({ where: { id: userId }, data: userData });
  }

  return getCurrentUser(userId);
}

// ---------------------------------------------------------------------------
// Add a phone number to an account that has none
// ---------------------------------------------------------------------------
// Google sign-in gives us a name and an email and no phone, so the website
// asks for one before letting a Google account carry on. Unverified, exactly
// like the sign-up form's ("Knowingly unverified", CLAUDE.md section 4).
//
// It only FILLS an empty phone. Changing a number already on file is the
// profile editor's job, and keeping this narrow means it cannot be used to
// swap the number a phone-code sign-in would reach.
//
// Stored through normalizePhone like sign-up, so it is found by the same
// lookup when they type it the same way at sign-in. Numbers are stored in
// whatever form people typed (CLAUDE.md section 4), so "taken" is decided on
// the last ten digits: +919876543210 on one account and 9876543210 on another
// would be one person's phone reaching two accounts.
// Held for the rest of the transaction by anyone giving an account this number,
// so the check below and the write after it are not interleaved with another's.
async function lockPhoneDigits(tx: Prisma.TransactionClient, phone: string) {
  const ten = phone.replace(/[^0-9]/g, '').slice(-10);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`phone:${ten}`}))`;
}

// True when another account holds the same last ten digits, in any stored form.
async function phoneHeldElsewhere(phone: string, exceptUserId = '', db: Prisma.TransactionClient = prisma) {
  const ten = phone.replace(/[^0-9]/g, '').slice(-10);
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User"
    WHERE id <> ${exceptUserId} AND phone IS NOT NULL
      AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = ${ten}
    LIMIT 1`;
  return rows.length > 0;
}

const phoneTaken = () =>
  new ApiError(409, 'That number is already on another CropBid account. Sign in with it, or use a different number.', 'PHONE_TAKEN');

export async function addPhone(userId: string, rawPhone: string) {
  const phone = normalizePhone(rawPhone);
  // Check and write under one lock on the ten digits, or two accounts saving
  // +919876543210 and 9876543210 at once both pass the check: the unique
  // index only sees two different strings.
  const written = await prisma
    .$transaction(async (tx) => {
      await lockPhoneDigits(tx, phone);
      if (await phoneHeldElsewhere(phone, userId, tx)) throw phoneTaken();
      return tx.user.updateMany({ where: { id: userId, phone: null }, data: { phone } });
    })
    .catch((err) => {
      // The same number in the same form, written by a path that takes no lock.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw phoneTaken();
      throw err;
    });
  if (written.count === 0) {
    const current = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true } });
    if (!current) throw new ApiError(404, 'User not found');
    // Already the same number: a double submit, not an error.
    if (current.phone !== phone) {
      throw new ApiError(409, 'This account already has a phone number. Change it from your profile.');
    }
  }
  return getCurrentUser(userId);
}

export async function completeBuyerOnboarding(userId: string, input: BuyerOnboardingInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !CAN_APPLY_AS_BUYER.includes(user.role)) {
    throw new ApiError(403, 'This account cannot submit a buyer application');
  }

  const ids = validateBuyerApplication(input);
  const data = {
    companyName: input.companyName,
    companyType: input.companyType,
    country: input.country || user.country || 'India',
    ...ids,
    annualProcurementVolume: input.annualProcurementVolume || null,
    outletCount: input.outletCount ?? null,
  };

  const existing = await prisma.buyerProfile.findUnique({ where: { userId } });

  if (existing) {
    if (!RESUBMITTABLE.includes(existing.status)) {
      throw new ApiError(409, 'Buyer application already exists');
    }
    // Conditioned on the status, not just checked against it. An admin
    // reviewing this application at the same moment commits a decision that a
    // plain update-by-userId would silently overwrite, leaving SUBMITTED
    // sitting on top of the reviewer, the audit row and the notification that
    // say otherwise. Losing the race means the decision landed first, and the
    // applicant is told so.
    const claimed = await prisma.buyerProfile.updateMany({
      where: { userId, status: { in: RESUBMITTABLE } },
      data: { ...data, status: 'SUBMITTED', submittedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new ApiError(409, 'Buyer application already exists');
    }
    const profile = await prisma.buyerProfile.findUniqueOrThrow({ where: { userId } });
    await recordAudit({
      actorId: userId, actorRole: 'BUYER',
      action: 'partner.application.resubmit',
      entityType: 'BuyerProfile', entityId: profile.id,
      metadata: { companyType: data.companyType, previousStatus: existing.status },
    });
    return profile;
  }

  const profile = await prisma.buyerProfile.create({
    data: { userId, ...data },
  });
  await recordAudit({
    actorId: userId, actorRole: 'BUYER',
    action: 'partner.application.submit',
    entityType: 'BuyerProfile', entityId: profile.id,
    metadata: { companyType: data.companyType },
  });
  return profile;
}

// ===========================================================================
// PHONE SIGN-IN — passwordless, the second lane
// ===========================================================================
// One flow covers signing up and signing in, because to the person typing
// their number there is no difference: the code proves the number, and the
// account is either found or created. It was the only way in until
// 2026-09-18, when password sign-up became the front door. It stays for
// accounts that have no password, and as the way back in for a phone-only
// account that has forgotten its password.
//
// A new account made here is a shopper, like one made by signup(). It used to
// take an intendedRole from the partner door and mint a FARMER or BUYER on the
// spot, before anyone had reviewed them. Approval is the only thing that grants
// either role now, so there is nothing for a caller to choose.

export async function pruneExpiredPhoneChallenges(): Promise<number> {
  const { count } = await prisma.phoneChallenge.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });
  return count;
}

// ---------------------------------------------------------------------------
// Step 1 — send a code to the handset
// ---------------------------------------------------------------------------
export async function startPhoneSignIn(input: {
  phone: string;
  /** Where to send the code if WhatsApp cannot reach the number. */
  email?: string;
}) {
  const phone = normalizePhone(input.phone);
  if (phone.replace(/[^0-9]/g, '').length < 7) {
    throw new ApiError(400, 'Enter a valid phone number');
  }

  // The column predates the shopper-first rule and is kept only so the row
  // still says what it will create.
  const intendedRole = 'CONSUMER';

  // A suspended account must not be able to pull a fresh code — the number is
  // checked here rather than at verification so the block is immediate.
  const existing = await prisma.user.findUnique({
    where: { phone },
    select: { suspended: true, email: true, name: true },
  });
  if (existing?.suspended) {
    throw new ApiError(403, 'This account has been suspended. Please contact support.');
  }

  // The email fallback prefers an address the person just typed, and otherwise
  // uses the one already on the account. A returning shopper therefore never
  // has to retype it, and a new number can still rescue itself by supplying one.
  const fallbackEmail = input.email ? normalizeEmail(input.email) || null : existing?.email ?? null;

  // Opportunistic sweep, same reasoning as pruneExpiredPendingSignups: cheap
  // indexed range delete, no scheduler in this codebase to run it otherwise.
  await pruneExpiredPhoneChallenges();

  // Cooldown before minting anything, so hammering "resend" cannot flood a
  // stranger's phone with our SMS.
  const live = await prisma.phoneChallenge.findUnique({ where: { phone } });
  if (live) {
    const sinceLastSend = Date.now() - live.lastSentAt.getTime();
    if (sinceLastSend < PHONE_OTP_RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((PHONE_OTP_RESEND_COOLDOWN_MS - sinceLastSend) / 1000);
      throw new ApiError(429, `Please wait ${wait}s before asking for another code`);
    }
  }

  const { code, codeHash } = generatePhoneOtp();
  const expiresAt = phoneOtpExpiry();

  // Upsert on phone: a resend REPLACES the live code, so one number never has
  // two valid codes at once.
  const challenge = await prisma.phoneChallenge.upsert({
    where: { phone },
    create: { phone, codeHash, intendedRole, expiresAt, email: fallbackEmail },
    update: {
      codeHash, intendedRole, expiresAt, email: fallbackEmail,
      attempts: 0, lastSentAt: new Date(),
    },
  });

  // A failed send is not swallowed — the person would be staring at a code box
  // with nothing to type. Scoped to OUR codeHash so a failure here can never
  // delete a row that holds a code someone else's request already delivered.
  let delivery;
  try {
    delivery = await deliverOtp({
      phone,
      code,
      ttlMinutes: PHONE_OTP_TTL_MS / 60_000,
      email: fallbackEmail,
      name: existing?.name ?? null,
    });
  } catch (err) {
    await prisma.phoneChallenge.deleteMany({ where: { id: challenge.id, codeHash } }).catch(() => {});
    // 422 rather than 500: "we could not reach that number, give us an email"
    // is something the person can act on, not a server fault.
    if (err instanceof OtpDeliveryError) {
      throw new ApiError(422, err.message, err.needsEmail ? 'NEEDS_EMAIL' : undefined);
    }
    throw err;
  }

  // Record which channel won, so a resend and the code screen agree with each
  // other about where the person should be looking.
  await prisma.phoneChallenge
    .update({ where: { id: challenge.id }, data: { channel: delivery.channel } })
    .catch(() => {});

  return {
    challengeId: challenge.id,
    phone,
    expiresAt,
    channel: delivery.channel,
    sentTo: delivery.sentTo,
    // Tells the client whether to ask for a name after the code — a returning
    // shopper should never be asked again. Not sensitive: anyone can discover
    // the same thing by attempting a signup with the number.
    isNewAccount: !existing,
  };
}

// ---------------------------------------------------------------------------
// Step 2 — check the code, then sign in or create the account
// ---------------------------------------------------------------------------
export async function verifyPhoneSignIn(input: { challengeId: string; code: string; name?: string; consent?: boolean }) {
  const challenge = await prisma.phoneChallenge.findUnique({ where: { id: input.challengeId } });

  // An unknown id and an expired one are the same thing to the user: whatever
  // they were holding is no longer usable, so start again.
  if (!challenge || challenge.expiresAt < new Date()) {
    if (challenge) await prisma.phoneChallenge.delete({ where: { id: challenge.id } }).catch(() => {});
    throw new ApiError(400, 'That code has expired — start again to get a new one');
  }

  // Claim an attempt BEFORE checking the code, in one statement that carries
  // the ceiling in its own WHERE. Reading `attempts` and then incrementing it
  // is not the same thing: a burst of parallel guesses all read the same zero,
  // all pass the check, and three tries at a six-digit code quietly becomes as
  // many as the attacker can open sockets for. The rate limiter does not cover
  // this either — its account key has no `challengeId` in it, so guesses from
  // different IPs never share a bucket.
  //
  // As an UPDATE with the condition inline, Postgres re-evaluates `attempts <
  // MAX` after taking the row lock, so the loser of a race sees the winner's
  // committed value and matches zero rows.
  const claimed = await prisma.phoneChallenge.updateMany({
    where: { id: challenge.id, codeHash: challenge.codeHash, attempts: { lt: PHONE_OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count === 0) {
    await prisma.phoneChallenge.delete({ where: { id: challenge.id } }).catch(() => {});
    throw new ApiError(429, 'Too many wrong codes — start again to get a new one');
  }

  if (!phoneOtpMatches(input.code, challenge.codeHash)) {
    const after = await prisma.phoneChallenge.findUnique({
      where: { id: challenge.id },
      select: { attempts: true },
    });
    const left = PHONE_OTP_MAX_ATTEMPTS - (after?.attempts ?? PHONE_OTP_MAX_ATTEMPTS);
    throw new ApiError(
      400,
      left > 0 ? `That code is not right — ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Too many wrong codes — start again to get a new one',
    );
  }

  // No refund for a correct code, deliberately. Handing the slot back was an
  // unconditional decrement by challenge id, which meant it could just as
  // easily cancel a wrong guess that landed in between and hand an attacker
  // back capacity they had already spent. The counter is only safe if nothing
  // ever gives to it.
  //
  // The cost is that a correct code submitted without a name — the one path
  // below that leaves the challenge alive — spends one of the three. The
  // client asks for the name on the same screen as the code, so that is one
  // try in an unusual case, against a ceiling that now cannot be walked back.

  const existing = await prisma.user.findUnique({
    where: { phone: challenge.phone },
    include: { farmerProfile: true, buyerProfile: true },
  });

  // A new account needs a name, and the client may not have asked for one yet.
  // Check BEFORE spending the challenge: consuming a correct code and then
  // refusing it would force someone to request a whole new SMS just because a
  // field was blank. The code stays valid until its own TTL runs out.
  const name = input.name?.trim();
  if (!existing && (!name || name.length < 2)) {
    throw new ApiError(400, 'Tell us your name to finish creating your account');
  }
  // Checked with the name, before the challenge is spent, so a refused box
  // costs them nothing but a tick. Only a new account is asked.
  if (!existing) assertConsentNotRefused(input.consent);

  // Correct code, and everything needed is present: the challenge is spent.
  //
  // The delete is the thing that makes the code single-use, so it decides who
  // continues rather than being tidy-up after the fact. Two requests carrying
  // the same correct code both get past the check above, and a swallowed delete
  // let both go on to mint tokens — and, on the signup path, to race over
  // creating the same account. Whoever's DELETE removes the row won.
  const spent = await prisma.phoneChallenge.deleteMany({ where: { id: challenge.id, codeHash: challenge.codeHash } });
  if (spent.count === 0) {
    throw new ApiError(400, 'That code has already been used — start again to get a new one');
  }

  // --- Returning account: just issue a session ---
  if (existing) {
    if (existing.suspended) {
      throw new ApiError(403, 'This account has been suspended. Please contact support.');
    }

    // The password-change flag rides this path as well. An admin who reset the
    // password knows a working one until the user picks their own, and signing
    // in by code instead does not make that any less true.
    const tokens = generateTokens(
      existing.id, existing.role, existing.mustChangePassword, existing.passwordResetAt,
    );
    // Conditional on the password being the one read a moment ago, like login
    // and refresh: a support reset landing in between would otherwise have its
    // revocation undone by this write, and this session was minted from the
    // state before it. Review caught this path after the other two were fixed.
    const claimed = await prisma.user.updateMany({
      where: { id: existing.id, password: existing.password },
      data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
    });
    if (claimed.count === 0) {
      throw new ApiError(401, 'Your account changed while signing in. Start again.');
    }

    const user = safeUser(existing);

    return { user, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, created: false };
  }

  // --- New account (name was validated above, before the challenge was spent) ---
  // No password column is written at all — this account signs in by code only
  // until someone sets a password from settings.
  const created = await prisma.user
    .create({
      data: {
        // Non-null: the guard above rejects a new account without one.
        name: name!,
        phone: challenge.phone,
        // Not challenge.intendedRole: a row written before the shopper-first
        // rule can still hold FARMER or BUYER for the few minutes it lives.
        role: 'CONSUMER',
        country: 'India',
        ...consentFields(input.consent),
      },
      include: { farmerProfile: true, buyerProfile: true },
    })
    .catch((err) => {
      // Two codes verified for the same number at once — the unique index picks
      // a winner and the loser gets the same message as any other stale attempt.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ApiError(409, 'That number was just registered — try signing in again');
      }
      throw err;
    });

  const tokens = generateTokens(created.id, created.role);
  await prisma.user.update({
    where: { id: created.id },
    data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
  });

  await recordAudit({
    actorId: created.id,
    actorRole: created.role,
    action: 'auth.phone.signup',
    entityType: 'User',
    entityId: created.id,
    metadata: { role: created.role },
  });

  const user = safeUser(created);

  return { user, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, created: true };
}

// ---------------------------------------------------------------------------
// Sign in with Google: one flow for signing up and signing in
// ---------------------------------------------------------------------------
// The person is found by their Google id, then by their email, and made if
// neither finds them, always as a shopper like every other lane (CLAUDE.md
// section 4).
//
// FINDING AN ACCOUNT BY EMAIL LINKS IT, which was the user's call. Google has
// just proved this person owns the address, which is more than sign-up ever
// asks: CropBid checks no email, so whoever registered an address first did so
// on their word alone. The link is recorded, so from then on they are found by
// their Google id. Signing in replaces the account's one refresh token, so any
// other session on it (somebody who registered the address before its owner
// arrived, say) ends at its next refresh.
//
// AND LINKING REMOVES THE PASSWORD (the user's call, 2026-10-06). Nothing
// proves who chose it: whoever registered the address first could otherwise
// go on signing in, change the password or delete the account after its owner
// arrived. Review caught that the first version kept it. A real owner who had
// a password signs in with Google from then on, or sets a new one with forgot
// password: the reset link is emailed to the address Google proved is theirs. A
// support reset still outstanding goes with it, since the temporary password
// it was about no longer exists. A phone number on the account is untouched,
// and is still a way in by WhatsApp code for whoever holds it (CLAUDE.md §4).
//
// Not for admin accounts. Their way in stays the password an admin was given,
// the same caution as support refusing to reset one (admin.service).
export async function signInWithGoogle(credential: string, consent?: boolean) {
  const identity = await verifyGoogleIdToken(credential);
  const withProfiles = { farmerProfile: true, buyerProfile: true };

  let user = await prisma.user.findUnique({ where: { googleId: identity.sub }, include: withProfiles });
  let linking = false;
  if (!user) {
    // Exact match first, then case-insensitive oldest first, the same order as
    // password login: rows from before emails were normalised can differ by
    // case alone, and going case-insensitive first would let an arbitrary one
    // of them answer for the address Google actually gave. Review caught it.
    user =
      (await prisma.user.findFirst({ where: { email: identity.email }, include: withProfiles })) ??
      (await prisma.user.findFirst({
        where: { email: { equals: identity.email, mode: 'insensitive' } },
        orderBy: { createdAt: 'asc' },
        include: withProfiles,
      }));
    if (user?.googleId) {
      // Linked to a different Google account, which then changed its address
      // to this one. Moving the link would hand the account over.
      throw new ApiError(409, 'This email is linked to a different Google account. Sign in with your password instead.');
    }
    linking = Boolean(user);
  }

  if (user) {
    if (user.role === 'ADMIN') {
      throw new ApiError(403, 'Admin accounts sign in with their password.');
    }
    if (user.suspended) {
      throw new ApiError(403, 'This account has been suspended. Please contact support.');
    }

    // The password-change flag rides this path as it does the phone code: an
    // admin reset is still outstanding however they came in. Not when linking,
    // which removes the password the reset was about.
    const tokens = linking
      ? generateTokens(user.id, user.role)
      : generateTokens(user.id, user.role, user.mustChangePassword, user.passwordResetAt);
    const passwordRemoved = linking && user.password != null;

    // Conditional on the password read above, like every other sign-in, so a
    // support reset landing in between is not undone by this write. And when
    // linking, on the account still having no Google id: two first sign-ins at
    // once both find it by email, and only one of them may write the link.
    const claimed = await prisma.user
      .updateMany({
        where: { id: user.id, password: user.password, googleId: linking ? null : identity.sub },
        data: {
          refreshToken: hashRefreshToken(tokens.refreshToken),
          ...(linking
            ? {
                googleId: identity.sub,
                password: null,
                // A reset link in flight would set a password nobody here
                // chose; the owner can ask for a fresh one.
                passwordResetToken: null,
                passwordResetExpires: null,
                mustChangePassword: false,
                passwordResetAt: null,
              }
            : {}),
        },
      })
      .catch((err) => {
        // The same Google id written to another row in the meantime.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { count: 0 };
        throw err;
      });
    if (claimed.count === 0) {
      throw new ApiError(409, 'Your account changed while signing in. Try again.');
    }

    if (linking) {
      await recordAudit({
        actorId: user.id,
        actorRole: user.role,
        action: 'auth.google.linked',
        entityType: 'User',
        entityId: user.id,
        metadata: { passwordRemoved },
      });
    }

    // googleId is set too, so the response reports the account as linked:
    // the website asks a Google account for a phone on that flag, and the row
    // read above still has the old null. Review caught a first link skipping it.
    const signedIn = linking
      ? { ...user, googleId: identity.sub, password: null, mustChangePassword: false, passwordResetAt: null }
      : user;
    return {
      user: safeUser(signedIn),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      created: false,
      // So the client can say the old password has stopped working, rather
      // than leave them to find out at their next password sign-in.
      passwordRemoved,
    };
  }

  // --- New account. No password: it signs in with Google until they set one
  // from change-password, exactly like an account made by phone code. ---
  // The sign-up tickbox, required rather than optional here: Google sign-in
  // is website only and shipped after the box did, so no client that offers
  // it predates the box. Asked only now, because an existing account already
  // agreed; the code tells the window to show the box (utils/consent.ts).
  if (consent !== true) throw new ApiError(400, CONSENT_REQUIRED_MESSAGE, 'CONSENT_REQUIRED');
  const emailLocal = identity.email.split('@')[0];
  const name = (identity.name && identity.name.length >= 2 ? identity.name : emailLocal).slice(0, 100);
  const created = await prisma.user
    .create({
      data: {
        name,
        email: normalizeEmail(identity.email),
        googleId: identity.sub,
        role: 'CONSUMER',
        country: 'India',
        ...consentFields(consent),
      },
      include: withProfiles,
    })
    .catch((err) => {
      // A second first sign-in for the same person, or the address registered
      // by password in the same instant. Trying again finds the account.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ApiError(409, 'That account was just created. Try signing in again.');
      }
      throw err;
    });

  const tokens = generateTokens(created.id, created.role);
  await prisma.user.update({
    where: { id: created.id },
    data: { refreshToken: hashRefreshToken(tokens.refreshToken) },
  });

  await recordAudit({
    actorId: created.id,
    actorRole: created.role,
    action: 'auth.google.signup',
    entityType: 'User',
    entityId: created.id,
  });

  return { user: safeUser(created), accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, created: true };
}
