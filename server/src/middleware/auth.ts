// =============================================================================
// Authentication Middleware
// =============================================================================
// This middleware sits between the route and the controller.
// It intercepts every request to protected routes and:
//   1. Extracts the JWT from the Authorization header
//   2. Verifies the token is valid and not expired
//   3. Attaches the user info (userId, role) to the request object
//   4. Refuses the request when the account owes a password change
//   5. Passes control to the next middleware or controller
//
// If the token is missing or invalid, the request is rejected with 401.
//
// THE PASSWORD-CHANGE GATE. An admin can reset the password of somebody who
// called in locked out, and reads a temporary one back to them. That password
// is good for exactly one thing: signing in and choosing a new one. This is
// where that is true rather than in the UI, because a temporary password
// handed out over the phone must not be a working account if the caller never
// reaches the change screen, or drives the API directly.
//
// The allow-list below is what a session in that state may still do: read who
// it is, change the password, and sign out. Everything else is 403 with a code
// the clients route on.
//
// BUYING MODE (X-Act-As: BUYER). A seller whose buyer application has also
// been approved, a local shop buying stock for itself, keeps one account and
// switches sides in the app. The token always carries the account's real role;
// while the app is in buying mode it sends this header, and the request is
// treated as a buyer's only after the database confirms an APPROVED buyer
// profile on that account. So every requireRole('BUYER') and every service
// that branches on req.user.role works unchanged, and nobody reaches the buyer
// side by setting a header. `accountRole` keeps the real role for anything
// that needs it. The live-auction socket authenticates separately and does not
// read this, so auctions are not open in buying mode.
//
// USAGE IN ROUTES:
//   router.get('/profile', authenticate, getProfile);    // Must be logged in
//   router.get('/listings', getListings);                 // Public, no auth
// =============================================================================

import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import { ApiError } from '../utils/ApiError';
import { prisma } from '../lib/prisma';

// Extend Express Request type to include our user data
// This lets TypeScript know that req.user exists on authenticated routes
declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: string;
        role: string;
        mustChangePassword?: boolean;
        /** Which reset this session belongs to; see utils/jwt. */
        resetAt?: number;
        /** The account's own role when `role` is a mode it is acting in. */
        accountRole?: string;
      };
    }
  }
}

// What a session holding a temporary password may still reach. Matched on the
// full path rather than the router-relative one, because this middleware is
// mounted from several routers and `req.path` is relative to whichever one.
const TEMP_PASSWORD_ALLOWS: { method: string; path: string }[] = [
  { method: 'POST', path: '/api/auth/change-password' },
  { method: 'GET', path: '/api/auth/me' },
  { method: 'POST', path: '/api/auth/logout' },
];

function mayActWithTempPassword(req: Request): boolean {
  // Query strings and trailing slashes are not part of the decision.
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '') || '/';
  return TEMP_PASSWORD_ALLOWS.some((a) => a.method === req.method && a.path === path);
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  // Extract token from: "Authorization: Bearer eyJhbGciOi..."
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new ApiError(401, 'Access token required. Please log in.');
  }

  const token = authHeader.split(' ')[1];

  // Only the verification is guarded. The gate below throws a 403 that the
  // clients route on, and inside this catch it would have come back out as
  // "Invalid or expired access token", sending a user who owes a password
  // change to the sign-in screen to type the temporary password again.
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    throw new ApiError(401, 'Invalid or expired access token');
  }

  // Attach user info to the request for use in controllers
  req.user = {
    userId: payload.userId,
    role: payload.role,
    mustChangePassword: payload.mustChangePassword === true,
    resetAt: payload.resetAt,
  };

  if (req.user.mustChangePassword && !mayActWithTempPassword(req)) {
    throw new ApiError(403, 'Choose a new password before you carry on', 'PASSWORD_CHANGE_REQUIRED');
  }

  const actAs = req.headers['x-act-as'];
  const hasActAs = actAs !== undefined && actAs !== '';
  const isAdmin = req.user.role === 'ADMIN';
  if (!hasActAs && !isAdmin) return next();

  // Async only on these two paths, so an ordinary request stays exactly as it
  // was. Express 5 would forward a rejected promise, but next(err) says so
  // outright.
  (async () => {
    if (isAdmin) await confirmAdmin(req.user!.userId);
    if (hasActAs) await actAsBuyer(req, String(actAs));
  })().then(() => next(), next);
}

// ---------------------------------------------------------------------------
// onlyForNamedAccount: a request may say whose it is (X-For-User)
// ---------------------------------------------------------------------------
// A phone is shared. Something one person started can go out after they signed
// out and somebody else signed in, and it would then run as that person: their
// address book would gain the first one's address, phone and exact door. Named,
// it is refused instead. Runs after authenticate. Without the header nothing
// changes, which is what older app builds send.
//
// A 403, not a 401: signing in again is not what is wrong.
export function onlyForNamedAccount(req: Request, _res: Response, next: NextFunction): void {
  const named = req.get('x-for-user');
  if (named && named !== req.user!.userId) {
    throw new ApiError(403, 'That was for another account', 'ANOTHER_ACCOUNT');
  }
  next();
}

// For a public route that shows more to someone signed in. No token is a guest
// and goes straight through. A token that IS sent is held to every rule above,
// so an expired one is a 401 and the client refreshes and asks again, rather
// than a signed-in person quietly getting the guest's answer.
export function authenticateIfPresent(req: Request, res: Response, next: NextFunction): void {
  if (!req.headers.authorization) return next();
  authenticate(req, res, next);
}

// AN ADMIN TOKEN IS CHECKED AGAINST THE ROW, HERE AND NOT IN requireRole.
// The role in an access token is what it was when the token was minted, so an
// admin demoted or suspended a minute ago would otherwise keep admin powers for
// the rest of the token's life. It has to be here, in the path every
// authenticated request takes: several reads grant platform-wide access from
// the role alone without requireRole (GET /transactions, a deal's detail,
// analytics), so a check in requireRole left those open. Review caught it.
// Every other role still trusts the token, so ordinary requests pay no round
// trip; admin traffic is a handful of people.
export async function confirmAdmin(userId: string): Promise<void> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, suspended: true },
  });
  if (!row || row.role !== 'ADMIN') {
    throw new ApiError(403, 'This account is no longer an admin');
  }
  if (row.suspended) {
    throw new ApiError(403, 'This account has been suspended. Please contact support.');
  }
}

async function actAsBuyer(req: Request, actAs: string): Promise<void> {
  if (actAs !== 'BUYER') {
    throw new ApiError(400, 'X-Act-As can only be BUYER');
  }
  const user = req.user!;
  // Already a buyer: nothing to switch.
  if (user.role === 'BUYER') return;
  if (user.role !== 'FARMER') {
    throw new ApiError(403, 'This account cannot buy', 'BUYER_MODE_NOT_APPROVED');
  }

  const profile = await prisma.buyerProfile.findUnique({
    where: { userId: user.userId },
    select: { status: true },
  });
  if (profile?.status !== 'APPROVED') {
    throw new ApiError(403, 'Your buyer application has not been approved yet', 'BUYER_MODE_NOT_APPROVED');
  }

  req.user = { ...user, role: 'BUYER', accountRole: user.role };
}
