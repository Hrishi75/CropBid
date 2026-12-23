// =============================================================================
// Auth Controller — HTTP Request/Response Layer
// =============================================================================
// Controllers are the "translator" between HTTP and business logic.
// They parse request bodies, call services, set cookies, and send responses.
//
// PATTERN: Every controller function is an async Express request handler.
// Errors thrown in services bubble up to the global errorHandler middleware.
// =============================================================================

import { toAsciiDigits } from '../services/auth.service';
import { Request, Response } from 'express';
import { z } from 'zod';
import * as authService from '../services/auth.service';
import { IDLE_TIMEOUT_MS } from '../utils/jwt';

// --- Zod Schemas for input validation ---

// One password policy, shared by signup / reset / change so the rules can
// never drift apart.
const passwordSchema = z.string()
  .min(8, 'Password must be at least 8 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one number');

// Forms send a blank field as an empty string. Treat that as "not provided"
// before validating, so an untouched box is absent rather than malformed.
const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

// The sign-up form asks for a mobile number, which is required, and an email
// address, which is optional (decided 2026-11-03). The account signs in with
// either one and the password. App builds from before that send one or the
// other in a single box; one that sends an email alone is refused with
// "Enter your mobile number", which is the right answer for a required field.
//
// There is no role field. Every account made here is a shopper (CLAUDE.md
// section 4). App builds from before that rule still send one from their old
// picker; zod drops keys the schema does not name, so it is never read.
// A 10-digit Indian mobile, with or without +91 or a leading 0, spaces, dashes
// or brackets. Sign-up and the add-a-number prompt both use it.
// Digits typed on a Hindi or other Indian keyboard are read as 0-9 first.
const indianMobile = z.preprocess((v) => (typeof v === 'string' ? toAsciiDigits(v) : v), z
  .string()
  .min(1, 'Enter your mobile number')
  .max(20)
  .refine(
    (v) => /^[0-9+\s\-()]+$/.test(v) && /^(\+?91|0)?[6-9]\d{9}$/.test(v.replace(/[\s\-()]/g, '')),
    'Enter a 10-digit mobile number',
  ));

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.preprocess(blankToUndefined, z.string().email('Invalid email address').optional()),
  password: passwordSchema,
  // Required since 2026-11-03: every account has a mobile number, and email is
  // the optional one (CLAUDE.md section 4). The same rule as adding one later.
  // A missing field reads as blank, so it gets the same message as an empty box.
  phone: z.preprocess((v) => (typeof v === 'string' ? v.trim() : v ?? ''), indianMobile),
  country: z.string().max(60).optional(),
  currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
  language: z.enum(['EN', 'HI', 'MR']).optional(),
  // The "18 or older and agree" tickbox (utils/consent.ts). Optional because
  // older app builds never send it; the service refuses an explicit false.
  consent: z.boolean().optional(),
});

// Buyer signup step 2. The code is retyped from an inbox, so accept the shapes
// people actually paste — surrounding whitespace, or the "483 920" that some
// mail clients render — and only then insist on exactly six digits.
export const verifySignupSchema = z.object({
  pendingId: z.string().min(1, 'Start the signup again to get a new code'),
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/\s/g, '') : v),
    z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code from your email'),
  ),
});

export const resendSignupOtpSchema = z.object({
  pendingId: z.string().min(1, 'Start the signup again to get a new code'),
});

// Login accepts phone OR email in one field. Older clients send it as
// `email`, newer ones as `identifier` — normalize before validating.
const loginSchema = z.object({
  identifier: z.string().min(1, 'Phone or email is required'),
  password: z.string().min(1, 'Password is required'),
});

const forgotPasswordSchema = z.object({
  email: z.string().email('Invalid email address'),
});

const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  password: passwordSchema,
});

const changePasswordSchema = z.object({
  // Empty is allowed here, and refused by the service for anyone it applies
  // to: bcrypt compares '' against the stored hash and fails. The one case
  // where it is legitimately blank is an account an admin has just reset,
  // which the service knows about and this schema does not.
  currentPassword: z.string().default(''),
  newPassword: passwordSchema,
});

const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Your password is required to delete the account'),
});

// PATCH /api/auth/me — a user editing their own account + role profile.
// Every field is optional; the service writes only the keys that are present.
// The account fields are shared; the role-specific fields live in per-role
// schemas and the handler picks the right one from req.user.role.
const accountFields = {
  name: z.string().min(2, 'Name must be at least 2 characters').max(100).optional(),
  phone: z.string().max(20).nullable().optional(),
  location: z.string().max(120).nullable().optional(),
  // Set by the language switcher, not by a form field. Until this existed the
  // preference lived only in the browser's localStorage, so the server had no
  // way to know a user reads Hindi — which is what decides whether a Devanagari
  // description gets stored as Hindi or Marathi (services/translation.service).
  language: z.enum(['EN', 'HI', 'MR']).optional(),
};

const updateFarmerProfileSchema = z.object({
  ...accountFields,
  farmSizeAcres: z.number().positive('Farm size must be greater than zero').optional(),
  cropsGrown: z.array(z.string().min(1)).min(1, 'Pick at least one crop').optional(),
  state: z.string().min(1, 'Enter your state / region').max(60).optional(),
  // Payout details. Optional everywhere: see payoutDetails.ts for why a blank
  // does not block an application, and for the rules the service applies to
  // whatever gets through this shape check.
  payoutUpiId: z.string().max(256).nullable().optional(),
  payoutAccountName: z.string().max(120).nullable().optional(),
  payoutAccountNumber: z.string().max(34).nullable().optional(),
  payoutIfsc: z.string().max(20).nullable().optional(),
});

const updateBuyerProfileSchema = z.object({
  ...accountFields,
  companyName: z.string().min(2, 'Company name must be at least 2 characters').max(120).optional(),
  companyType: z.enum(['PROCESSOR', 'FMCG', 'RESTAURANT', 'EXPORTER', 'RETAILER']).optional(),
  taxId: z.string().max(40).nullable().optional(),
  annualProcurementVolume: z.string().max(60).nullable().optional(),
});

const updateAccountBasicsSchema = z.object(accountFields);

// Cookie options for the refresh token
// WHY THESE OPTIONS?
//   httpOnly: true   → JavaScript cannot access it (prevents XSS theft)
//   secure           → HTTPS only in production (required when sameSite='none')
//   sameSite         → 'none' in production, which requires secure:true. It was
//                      required when the API (Render) and client (Vercel) were on
//                      different domains. Both now sit under cropbid.in
//                      (api.cropbid.in and cropbid.in), which is the same site,
//                      so 'lax' would also be sent; moving to it is a separate
//                      change, not a cleanup.
//                      In development both run on localhost, so 'lax' is fine.
//   maxAge           → The idle window PLUS a grace period, re-set on every
//                      refresh so the cookie slides forward with the token it
//                      carries. See COOKIE_GRACE_MS for why it isn't an exact
//                      match.
//   path: '/api/auth'→ Only sent to auth endpoints (not every API call)
const isProd = process.env.NODE_ENV === 'production';

// Native apps (Expo) have no cookie jar. On the CREDENTIALED endpoints
// (signup/login) they send `X-Client: mobile` and we return the refresh token
// in the JSON body too; the app stores it in expo-secure-store. This header is
// safe to trust here because the caller already proved knowledge of the
// password — an XSS payload can't forge a login. The /refresh endpoint does NOT
// trust this header (it rides an existing session); see refreshHandler.
function isMobileClient(req: Request): boolean {
  return req.headers['x-client'] === 'mobile';
}

// The cookie deliberately OUTLIVES the token inside it by a few minutes.
// If the two expired together, the browser would discard the cookie at the
// same instant the token aged out, /refresh would see no cookie at all, and
// the user would get a bare "No refresh token" instead of being told they were
// signed out for being idle. Letting the dead token arrive lets the server
// name the reason (SESSION_IDLE). This grants no access: the token is the
// authority and it is already expired by then — the cookie is just an envelope.
const COOKIE_GRACE_MS = 5 * 60 * 1000;

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: isProd,
  sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
  maxAge: IDLE_TIMEOUT_MS + COOKIE_GRACE_MS,
  path: '/api/auth',
};

// Starts the session a sign-in just earned, on the right terms for the client.
// The website keeps its httpOnly cookie and 15-minute idle window. The phone app
// has no idle sign-out (2026-11-23): its token is exchanged here for a long one,
// through refresh() so every conditional credential write still guards it, and
// no cookie is set because the app keeps the token in secure storage. One helper
// so a sign-in path added later cannot hand the app a 15-minute session.
async function startSession<T extends { accessToken: string; refreshToken: string }>(
  req: Request,
  res: Response,
  session: T,
): Promise<{ accessToken: string; refreshToken?: string }> {
  if (!isMobileClient(req)) {
    res.cookie('refreshToken', session.refreshToken, REFRESH_COOKIE_OPTIONS);
    return { accessToken: session.accessToken };
  }
  const app = await authService.refresh(session.refreshToken, { appSession: true, signIn: true });
  return { accessToken: app.accessToken, refreshToken: app.refreshToken };
}

// ---------------------------------------------------------------------------
// POST /api/auth/signup
// ---------------------------------------------------------------------------
// Always a shopper, always 201 with the account and a session. Buyers used to
// get a 202 and an emailed code here; that path is unreachable now that nobody
// signs up as a buyer, and /signup/verify only finishes signups started before.
export async function signupHandler(req: Request, res: Response) {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const { name, email, password, phone, country, currency, language, consent } = parsed.data;

  const result = await authService.signup({
    name, email, password, phone, country, currency, language, consent,
  });

  // Set refresh token as httpOnly cookie
  const session = await startSession(req, res, result);

  // Send access token in response body (client stores in memory)
  res.status(201).json({
    user: result.user,
    accessToken: session.accessToken,
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/signup/verify — buyer signup, step 2
// ---------------------------------------------------------------------------
export async function verifySignupHandler(req: Request, res: Response) {
  const parsed = verifySignupSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const result = await authService.verifyBuyerSignup(parsed.data);

  // The account exists as of this call, so this is where the session starts —
  // same response shape as a farmer's 201 from /signup.
  const session = await startSession(req, res, result);

  res.status(201).json({
    user: result.user,
    accessToken: session.accessToken,
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/signup/resend — email a fresh code
// ---------------------------------------------------------------------------
export async function resendSignupOtpHandler(req: Request, res: Response) {
  const parsed = resendSignupOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const pending = await authService.resendBuyerSignupOtp(parsed.data);

  res.status(202).json({
    pendingSignup: {
      pendingId: pending.pendingId,
      email: pending.email,
      expiresAt: pending.expiresAt.toISOString(),
    },
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/login
// ---------------------------------------------------------------------------
export async function loginHandler(req: Request, res: Response) {
  const parsed = loginSchema.safeParse({
    ...req.body,
    identifier: req.body?.identifier ?? req.body?.email ?? req.body?.phone,
  });
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const { identifier, password } = parsed.data;

  const result = await authService.login({ identifier, password });

  const session = await startSession(req, res, result);

  res.json({
    user: result.user,
    accessToken: session.accessToken,
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/refresh
// ---------------------------------------------------------------------------
// Called automatically by the Axios interceptor when access token expires.
// Web reads the refresh token from the httpOnly cookie; mobile sends it in the
// request body or the X-Refresh-Token header (no cookie jar on native).
export async function refreshHandler(req: Request, res: Response) {
  const cookieToken = req.cookies?.refreshToken;
  const explicitToken =
    (req.headers['x-refresh-token'] as string | undefined) || req.body?.refreshToken;

  // A token supplied EXPLICITLY (header/body) marks a native client, and wins
  // over any cookie: iOS can keep a cookie from an older build, and reading that
  // stale one would end a session whose real token is in secure storage. Only
  // then is the rotated token echoed back. We must NOT key this off the
  // client-controlled `X-Client` header: a web XSS payload could spoof it on a
  // cookie-bearing /refresh and exfiltrate the rotated token, defeating the
  // whole point of the httpOnly cookie. Sending the token itself is proof a
  // script on the website cannot produce, because it cannot read the cookie.
  const refreshToken = explicitToken || cookieToken;
  const isNativeRefresh = !!explicitToken;

  if (!refreshToken) {
    res.status(401).json({ error: true, message: 'No refresh token' });
    return;
  }

  // An installed app still holding a 15-minute token moves to a long one here.
  const result = await authService.refresh(refreshToken, { appSession: isNativeRefresh });

  // Set the NEW refresh token (token rotation). The website's only copy.
  if (!isNativeRefresh) {
    res.cookie('refreshToken', result.refreshToken, REFRESH_COOKIE_OPTIONS);
  }

  res.json({
    user: result.user,
    accessToken: result.accessToken,
    ...(isNativeRefresh ? { refreshToken: result.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/logout
// ---------------------------------------------------------------------------
export async function logoutHandler(req: Request, res: Response) {
  // Clear the refresh token cookie — attributes must match the ones used to set
  // it (secure + sameSite) or the browser won't clear a cross-site cookie in prod.
  res.clearCookie('refreshToken', {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
    path: '/api/auth',
  });

  // If user is authenticated, also clear from database
  try {
    if (req.user) {
      await authService.logout(req.user.userId);
    }
  } catch (err) {
    // Don't crash if token is already invalid — logout should always succeed
    console.error('Logout cleanup error (non-fatal):', err);
  }

  res.json({ message: 'Logged out successfully' });
}

// ---------------------------------------------------------------------------
// GET /api/auth/me
// ---------------------------------------------------------------------------
// Returns the current user's profile (requires authentication)
export async function getMeHandler(req: Request, res: Response) {
  const user = await authService.getCurrentUser(req.user!.userId);
  res.json({ user });
}

// ---------------------------------------------------------------------------
// PATCH /api/auth/me
// ---------------------------------------------------------------------------
// Any signed-in user edits their account (+ role profile) after onboarding.
// Returns the same { user } shape as GET /me so the client can drop it
// straight into state. The role decides which schema + service run.
export async function updateProfileHandler(req: Request, res: Response) {
  const role = req.user!.role;
  const schema =
    role === 'FARMER' ? updateFarmerProfileSchema :
    role === 'BUYER' ? updateBuyerProfileSchema :
    updateAccountBasicsSchema;

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const userId = req.user!.userId;
  const user =
    role === 'FARMER' ? await authService.updateFarmerProfile(userId, parsed.data) :
    role === 'BUYER' ? await authService.updateBuyerProfile(userId, parsed.data) :
    await authService.updateAccountBasics(userId, parsed.data);

  res.json({ user });
}

// ---------------------------------------------------------------------------
// POST /api/auth/me/phone — add a number to an account with none
// ---------------------------------------------------------------------------
// An Indian mobile: ten digits starting 6 to 9, optionally after +91, 91 or a
// leading 0, with spaces, dashes and brackets allowed. Only checked here: the
// service stores it through normalizePhone, as sign-up does, so the form they
// typed is the form sign-in finds.
export const addPhoneSchema = z.object({
  phone: z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), indianMobile),
});

export async function addPhoneHandler(req: Request, res: Response) {
  const parsed = addPhoneSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: true, message: parsed.error.issues[0]?.message || 'Invalid input' });
    return;
  }
  const user = await authService.addPhone(req.user!.userId, parsed.data.phone);
  res.json({ user });
}

// ---------------------------------------------------------------------------
// POST /api/auth/me/avatar
// ---------------------------------------------------------------------------
// Multer + Sharp (middleware/upload.ts) have already validated, squared, and
// stored the photo; here we just persist its path. Same { user } shape as /me.
export async function updateAvatarHandler(req: Request, res: Response) {
  const avatarPath = (req as any).processedAvatar as string | undefined;
  if (!avatarPath) {
    res.status(400).json({ error: true, message: 'Attach an image in the "avatar" field' });
    return;
  }

  const user = await authService.updateAvatar(req.user!.userId, avatarPath);
  res.json({ user });
}

// ---------------------------------------------------------------------------
// POST /api/auth/forgot-password
// ---------------------------------------------------------------------------
// Always answers 200 with the same message whether or not the email has an
// account — see requestPasswordReset for why (email enumeration).
export async function forgotPasswordHandler(req: Request, res: Response) {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  try {
    await authService.requestPasswordReset(parsed.data.email);
  } catch (err) {
    // Still answer 200 — a bubbled 500 (e.g. SMTP down) only ever fires for
    // real accounts (unknown emails return silently), which would hand
    // attackers the enumeration signal this endpoint exists to hide.
    console.error('[forgot-password] delivery error (non-fatal):', err);
  }

  res.json({
    message: 'If an account exists for that email, a reset link is on its way.',
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/reset-password
// ---------------------------------------------------------------------------
export async function resetPasswordHandler(req: Request, res: Response) {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  await authService.resetPassword(parsed.data.token, parsed.data.password);

  res.json({ message: 'Password updated. You can now sign in with your new password.' });
}

// ---------------------------------------------------------------------------
// POST /api/auth/change-password
// ---------------------------------------------------------------------------
export async function changePasswordHandler(req: Request, res: Response) {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  const tokens = await authService.changePassword(
    req.user!.userId,
    parsed.data.currentPassword,
    parsed.data.newPassword,
    // Whether THIS session is one the reset minted. The row saying an account
    // owes a change is not enough to skip the current password: a token from
    // before the reset would inherit the exception. See the service.
    req.user!.mustChangePassword === true,
    req.user!.resetAt,
  );

  // The service rotated the refresh token to evict any stolen session; hand
  // the new one back the same way login does so THIS session stays alive.
  // Trusting X-Client here is fine: the caller just proved the password.
  const session = await startSession(req, res, tokens);

  // The access token comes back to every client, not just the app. It is the
  // one the caller must use from here: the token they sent may carry
  // mustChangePassword, which the middleware refuses everything with, and it
  // lives another five minutes. The user rides along for the same reason, so
  // the client's copy stops saying a change is owed.
  res.json({
    message: 'Password changed successfully.',
    user: await authService.getCurrentUser(req.user!.userId),
    accessToken: session.accessToken,
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// DELETE /api/auth/me
// ---------------------------------------------------------------------------
// Permanently deletes (or, when financial records pin the row, anonymizes)
// the caller's account. The body must carry the current password — see
// authService.deleteAccount. On success the session is gone server-side, so
// also drop the refresh cookie like logout does.
export async function deleteAccountHandler(req: Request, res: Response) {
  const parsed = deleteAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }

  await authService.deleteAccount(req.user!.userId, parsed.data.password);

  res.clearCookie('refreshToken', {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
    path: '/api/auth',
  });

  res.json({ message: 'Your account has been deleted.' });
}

// ===========================================================================
// PHONE SIGN-IN — passwordless, one flow for signing up and signing in
// ===========================================================================

const startPhoneSignInSchema = z.object({
  phone: z
    .string()
    .max(20)
    .regex(/^[+0-9][0-9\s\-()]*$/, 'Enter a valid phone number')
    .refine((v) => v.replace(/[^0-9]/g, '').length >= 7, 'Enter a valid phone number'),
  // No intendedRole any more: a new account is always a shopper. Older web
  // builds still send one; zod drops it unread.
  // Where to send the code if WhatsApp can't reach the number. Supplied on a
  // second attempt, after the first came back NEEDS_EMAIL. Blank is "absent".
  email: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().email('Enter a valid email address').optional(),
  ),
});

// POST /api/auth/phone/start — send a code
export async function startPhoneSignInHandler(req: Request, res: Response) {
  const parsed = startPhoneSignInSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: true, message: parsed.error.issues[0]?.message || 'Invalid input' });
    return;
  }
  const result = await authService.startPhoneSignIn(parsed.data);
  res.status(202).json({
    challenge: {
      challengeId: result.challengeId,
      phone: result.phone,
      expiresAt: result.expiresAt.toISOString(),
      isNewAccount: result.isNewAccount,
      // Which channel carried it, and a masked destination — so the next
      // screen can name the right place to look.
      channel: result.channel,
      sentTo: result.sentTo,
    },
  });
}

const verifyPhoneSignInSchema = z.object({
  challengeId: z.string().min(1, 'Start again to get a new code'),
  // Accept what people actually paste — surrounding space, or the "483 920"
  // some SMS clients render — then insist on exactly six digits.
  code: z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/\s/g, '') : v),
    z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code we sent you'),
  ),
  // Only read when the code creates a new account.
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100).optional(),
  // Likewise, the sign-up tickbox (utils/consent.ts).
  consent: z.boolean().optional(),
});

// POST /api/auth/phone/verify — check the code, sign in or create the account
export async function verifyPhoneSignInHandler(req: Request, res: Response) {
  const parsed = verifyPhoneSignInSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: true, message: parsed.error.issues[0]?.message || 'Invalid input' });
    return;
  }
  const result = await authService.verifyPhoneSignIn(parsed.data);

  const session = await startSession(req, res, result);
  res.status(result.created ? 201 : 200).json({
    user: result.user,
    accessToken: session.accessToken,
    created: result.created,
    // Native clients have no cookie jar — same contract as signup/login. Safe
    // here for the same reason: the caller just proved control of the number.
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/google: sign in (or up) with a Google ID token
// ---------------------------------------------------------------------------
// The body is the `credential` the Google button hands the browser. Everything
// it proves is checked in the service; this is only its shape.
const googleSignInSchema = z.object({
  credential: z.string({ error: 'Google did not send a sign-in. Try again.' })
    .min(1, 'Google did not send a sign-in. Try again.').max(4096),
  // The sign-up tickbox. Read only when Google makes a new account, which
  // it refuses without it (utils/consent.ts).
  consent: z.boolean().optional(),
});

export async function googleSignInHandler(req: Request, res: Response) {
  const parsed = googleSignInSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: true, message: parsed.error.issues[0]?.message || 'Invalid input' });
    return;
  }
  const result = await authService.signInWithGoogle(parsed.data.credential, parsed.data.consent);

  const session = await startSession(req, res, result);
  res.status(result.created ? 201 : 200).json({
    user: result.user,
    accessToken: session.accessToken,
    created: result.created,
    passwordRemoved: Boolean('passwordRemoved' in result && result.passwordRemoved),
    ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/onboarding/farmer — submit (or resubmit) a SELLER application
// ---------------------------------------------------------------------------
// Field shapes are checked here; WHICH fields a given sellerType must provide
// is a business rule and lives in auth.service.validateSellerApplication.
const sellerApplicationSchema = z.object({
  sellerType: z.enum(['FARMER', 'LOCAL_SHOP', 'WHOLESALER']).optional(),
  farmSizeAcres: z.number().positive().max(1_000_000).optional(),
  cropsGrown: z.array(z.string().min(1).max(80)).max(60).optional(),
  state: z.string().min(1, 'State is required').max(80),
  country: z.string().max(60).optional(),
  fpoName: z.string().max(160).optional(),
  apmcLicense: z.string().max(80).optional(),
  organicCertified: z.boolean().optional(),
  certificationBody: z.string().max(80).optional(),
  businessName: z.string().max(120).optional(),
  shopType: z.enum(['KIRANA', 'VEGETABLE', 'DAIRY', 'BAKERY', 'GENERAL', 'OTHER']).optional(),
  address: z.string().max(240).optional(),
  fssaiLicense: z.string().max(40).optional(),
  gstin: z.string().max(20).optional(),
  // Required by the service, which owns the rule and the message; zod only
  // bounds the length so an essay never reaches it.
  pan: z.string().max(20).optional(),
  farmerId: z.string().max(30).optional(),
  minOrderValue: z.number().positive().optional(),
  leadTimeDays: z.number().int().min(0).max(60).optional(),
  // Payout details. Optional everywhere: see payoutDetails.ts for why a blank
  // does not block an application, and for the rules the service applies to
  // whatever gets through this shape check.
  payoutUpiId: z.string().max(256).optional(),
  payoutAccountName: z.string().max(120).optional(),
  payoutAccountNumber: z.string().max(34).optional(),
  payoutIfsc: z.string().max(20).optional(),
});

export async function farmerOnboardingHandler(req: Request, res: Response) {
  const parsed = sellerApplicationSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }
  const profile = await authService.completeFarmerOnboarding(
    req.user!.userId,
    parsed.data,
  );
  res.status(201).json({ profile });
}

// ---------------------------------------------------------------------------
// POST /api/auth/onboarding/buyer — submit (or resubmit) a BUYER application
// ---------------------------------------------------------------------------
const buyerApplicationSchema = z.object({
  companyName: z.string().min(2, 'Company name is required').max(160),
  companyType: z.enum(['PROCESSOR', 'FMCG', 'RESTAURANT', 'EXPORTER', 'RETAILER', 'WHOLESALER', 'SMALL_BUSINESS']),
  country: z.string().max(60).optional(),
  taxId: z.string().max(40).optional(),
  pan: z.string().max(20).optional(),
  fssaiLicense: z.string().max(40).optional(),
  iecCode: z.string().max(20).optional(),
  annualProcurementVolume: z.string().max(80).optional(),
  outletCount: z.number().int().min(1).max(10_000).optional(),
});

export async function buyerOnboardingHandler(req: Request, res: Response) {
  const parsed = buyerApplicationSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message || 'Invalid input';
    res.status(400).json({ error: true, message: firstError });
    return;
  }
  const profile = await authService.completeBuyerOnboarding(
    req.user!.userId,
    parsed.data,
  );
  res.status(201).json({ profile });
}
