// =============================================================================
// Auth Context — Central Authentication State
// =============================================================================
// This React Context provides auth state to the ENTIRE application.
// Any component can use useAuth() to:
//   - Check if the user is logged in
//   - Get the current user's data and role
//   - Call login(), signup(), logout()
//
// HOW IT WORKS:
// 1. On app load, it calls /api/auth/refresh to restore session from cookie
// 2. On login/signup, it stores the access token in memory and user in state
// 3. On logout, it clears everything and redirects to login
//
// WHY CONTEXT INSTEAD OF REDUX/ZUSTAND?
// Auth state is simple (one user object + loading boolean). Context is built
// into React, requires no extra libraries, and is perfectly efficient for
// data that changes infrequently (login/logout events).
// =============================================================================

import { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import type { ReactNode } from 'react';
import api, { keepAliveSession, refreshSession, setAccessToken, setActAs } from '../lib/axios';
import {
  clearActivity,
  isIdle,
  markActivity,
  markSynced,
  setLogoutReason,
  watchIdle,
} from '../lib/idle';
import type { User } from '../types';
import { canSwitchToBuying, type AccountMode } from '../utils/accountMode';
import { forgetAiPlan } from '../utils/aiPlanStore';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  /**
   * Passwordless step 1 — send a 6-digit code, over WhatsApp where possible.
   * `email` is only read when WhatsApp couldn't reach the number: the first
   * attempt fails with NEEDS_EMAIL, and the retry carries an address.
   */
  startPhoneSignIn: (phone: string, email?: string) => Promise<PhoneChallenge>;
  /**
   * Passwordless step 2: check the code; `name` and `consent` (the sign-up
   * tickbox) are only read for a new account.
   */
  verifyPhoneSignIn: (challengeId: string, code: string, name?: string, consent?: boolean) => Promise<PhoneSignInResult>;
  /**
   * Sign in or up with the ID token Google's button handed back. `consent`
   * is the sign-up tickbox, which the server requires only for a new account.
   */
  signInWithGoogle: (credential: string, consent?: boolean) => Promise<GoogleSignInResult>;
  signup: (data: SignupData) => Promise<SignupResult>;
  verifySignupOtp: (pendingId: string, code: string) => Promise<void>;
  resendSignupOtp: (pendingId: string) => Promise<PendingSignup>;
  logout: () => Promise<void>;
  updateUser: (user: User) => void;
  /** The account's own role, whatever side it is on. */
  accountRole: User['role'] | null;
  /** SELL or BUY. BUY only for a seller whose buyer application is approved. */
  mode: AccountMode;
  switchMode: (m: AccountMode) => void;
}

const MODE_KEY = 'cb-mode';

interface SignupData {
  name: string;
  // The phone is required and the email optional (decided 2026-11-03); either
  // one signs in. No role: the server makes every new account a shopper.
  phone: string;
  email?: string;
  password: string;
  country?: string;
  currency?: string;
  language?: string;
  /** "I am 18 or older and agree to the Terms and Privacy Policy". The server records when. */
  consent: boolean;
}

/** Which channel actually carried the code. */
export type OtpChannel = 'whatsapp' | 'sms' | 'email' | 'console';

// A live phone challenge: a code is in flight to this number.
export interface PhoneChallenge {
  challengeId: string;
  phone: string;
  expiresAt: string;
  /** Whether verifying will CREATE an account — the UI asks for a name if so. */
  isNewAccount: boolean;
  /** Where the code actually went, so the screen names the right place. */
  channel: OtpChannel;
  /** Masked destination, safe to display: "•••••43210" or "a•••@farm.in". */
  sentTo: string;
}

export interface GoogleSignInResult extends PhoneSignInResult {
  /** True when this sign-in linked an account and removed its old password. */
  passwordRemoved: boolean;
}

export interface PhoneSignInResult {
  user: User;
  /** True when this sign-in created the account rather than resuming one. */
  created: boolean;
}

// A buyer signup that has been parked pending email verification. No account
// exists yet — pendingId identifies the parked details, not a user.
export interface PendingSignup {
  pendingId: string;
  email: string;
  expiresAt: string;
}

// signup() ends one of two ways depending on role, so callers have to branch:
// farmers and consumers are signed in on the spot, buyers have a code to enter
// first — only a company account has to prove it controls its email.
export type SignupResult =
  | { status: 'created' }
  | { status: 'verification-required'; pending: PendingSignup };

const AuthContext = createContext<AuthContextType | null>(null);

// Non-secret UX hint: "this browser had a session". Recorded on every auth
// transition so a surface can tell a returning visitor from a first-time one
// without waiting on /auth/refresh. The actual token still lives in memory
// only — this is just a boolean flag.
//
// NOTE: nothing reads it at the moment. The root route used to, to decide
// whether to block the homepage on the session check; it no longer blocks
// anyone (see RootRedirect), which is what removed the worst of the reload
// flicker. Kept because it is the cheap answer to "should this slot wait for
// auth rather than guess?" if a surface needs one again.
export const SESSION_HINT_KEY = 'cb_has_session';
function setSessionHint(on: boolean) {
  try {
    if (on) localStorage.setItem(SESSION_HINT_KEY, '1');
    else localStorage.removeItem(SESSION_HINT_KEY);
  } catch { /* localStorage unavailable — ignore */ }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true); // True until initial auth check
  // Which side a seller approved to buy is on, remembered in this browser.
  const [mode, setMode] = useState<AccountMode>(() => {
    try { return localStorage.getItem(MODE_KEY) === 'BUY' ? 'BUY' : 'SELL'; } catch { return 'SELL'; }
  });
  // Only while the account may actually buy: a revoked approval drops it back.
  const buying = mode === 'BUY' && canSwitchToBuying(user);
  // During render, not in an effect, so the first request a buyer page makes
  // on mount already carries the header.
  setActAs(buying ? 'BUYER' : null);
  const switchMode = useCallback((m: AccountMode) => {
    setMode(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* not remembering is fine */ }
  }, []);
  // In buying mode the account appears as a BUYER, so every route, nav item
  // and check that reads user.role shows the buyer side unchanged.
  const effectiveUser = useMemo<User | null>(
    () => (user && buying ? { ...user, role: 'BUYER' } : user),
    [user, buying],
  );

  // -------------------------------------------------------------------------
  // On mount: Try to restore session from refresh token cookie
  // -------------------------------------------------------------------------
  useEffect(() => {
    async function restoreSession() {
      // Idle sessions don't survive a reload either. The server would reject
      // the expired refresh token anyway; checking first saves the round-trip
      // and lets us name the reason on the login screen.
      if (isIdle()) {
        clearActivity();
        setLogoutReason('idle');
        setSessionHint(false);
        setLoading(false);
        return;
      }

      try {
        const { data } = await refreshSession();
        setAccessToken(data.accessToken);
        setUser(data.user);
        setSessionHint(true);
        markActivity(true); // Restored session starts its idle clock now
        markSynced();       // ...and this call just rotated the refresh token
      } catch {
        // No valid refresh token — user is not logged in
        // This is normal for first-time visitors
        setSessionHint(false);
      } finally {
        setLoading(false);
      }
    }

    restoreSession();

    // Listen for forced logout (from axios interceptor when refresh fails)
    const handleLogout = () => {
      setAccessToken(null);
      setUser(null);
      setSessionHint(false);
      clearActivity();
    };
    window.addEventListener('auth:logout', handleLogout);
    return () => window.removeEventListener('auth:logout', handleLogout);
  }, []);

  // What this account answered on the locked AI card goes with its session. In
  // the cleanup, so it runs on sign-out and on a switch to another account, and
  // before the next person's pages read theirs.
  const userId = user?.id;
  useEffect(() => () => forgetAiPlan(), [userId]);

  // -------------------------------------------------------------------------
  // Idle timeout — sign out after 15 minutes with no interaction
  // -------------------------------------------------------------------------
  // Only runs while someone is signed in; see lib/idle.ts for what counts as
  // activity and why the server enforces the same window independently.
  useEffect(() => {
    if (!user) return;

    return watchIdle(
      () => {
        setLogoutReason('idle');
        // Fire-and-forget: /auth/logout clears the server-side refresh token, but
        // local state must drop regardless of whether that call succeeds.
        void logout();
      },
      // Keepalive: interaction that makes no API calls (reading a long page,
      // filling a long form) still has to reach the server, or its refresh
      // token ages out while this tab believes the user is active. It shares
      // the interceptor's refresh lock — see keepAliveSession in lib/axios.
      () => void keepAliveSession(),
    );
  }, [user]);

  // -------------------------------------------------------------------------
  // Login
  // -------------------------------------------------------------------------
  async function login(identifier: string, password: string) {
    const { data } = await api.post('/auth/login', { identifier, password });
    setAccessToken(data.accessToken);
    setUser(data.user);
    setSessionHint(true);
    // Start the idle clock fresh — a stale stamp from an earlier session would
    // otherwise trip the watchdog the instant it starts.
    markActivity(true);
    markSynced();
    // Returned (not just set) so the login page can route on where this
    // account stands — a pending partner goes to /partner/status, not "/".
    return data.user as User;
  }

  // -------------------------------------------------------------------------
  // Phone sign-in (passwordless)
  // -------------------------------------------------------------------------
  // One flow for signing up and signing in: the code proves the number, and
  // the account is either found or created, always as a shopper. The second
  // lane since password sign-up arrived; see components/auth/AuthModal.tsx.
  async function startPhoneSignIn(phone: string, email?: string): Promise<PhoneChallenge> {
    const { data } = await api.post('/auth/phone/start', { phone, email });
    return data.challenge as PhoneChallenge;
  }

  async function verifyPhoneSignIn(
    challengeId: string,
    code: string,
    name?: string,
    consent?: boolean,
  ): Promise<PhoneSignInResult> {
    const { data } = await api.post('/auth/phone/verify', { challengeId, code, name, consent });
    setAccessToken(data.accessToken);
    setUser(data.user);
    setSessionHint(true);
    // Same reasoning as login(): start the idle clock fresh so a stale stamp
    // from an earlier session can't trip the watchdog immediately.
    markActivity(true);
    markSynced();
    return { user: data.user as User, created: Boolean(data.created) };
  }

  // -------------------------------------------------------------------------
  // Sign in with Google
  // -------------------------------------------------------------------------
  // Also one flow for signing up and signing in. The server finds the account
  // by Google id or email, links it, or makes a shopper; see signInWithGoogle
  // in the server's auth.service.
  async function signInWithGoogle(credential: string, consent?: boolean): Promise<GoogleSignInResult> {
    const { data } = await api.post('/auth/google', { credential, consent });
    setAccessToken(data.accessToken);
    setUser(data.user);
    setSessionHint(true);
    markActivity(true);
    markSynced();
    return {
      user: data.user as User,
      created: Boolean(data.created),
      passwordRemoved: Boolean(data.passwordRemoved),
    };
  }

  // -------------------------------------------------------------------------
  // Signup
  // -------------------------------------------------------------------------
  // Farmers come back 201 with a session. Buyers come back 202 with a pendingId
  // and no tokens: their account does not exist until the emailed code is
  // returned to verifySignupOtp below.
  async function signup(signupData: SignupData): Promise<SignupResult> {
    const { data, status } = await api.post('/auth/signup', signupData);

    if (status === 202 && data.pendingSignup) {
      return { status: 'verification-required', pending: data.pendingSignup };
    }

    setAccessToken(data.accessToken);
    setUser(data.user);
    setSessionHint(true);
    markActivity(true);
    markSynced();
    return { status: 'created' };
  }

  // -------------------------------------------------------------------------
  // Buyer signup — step 2
  // -------------------------------------------------------------------------
  // The account is created server-side by this call, so this is where a buyer's
  // session actually begins — which means it starts the idle clock too, exactly
  // like login and a farmer's signup do. Without markActivity a stale stamp
  // from an earlier visit would trip the idle watchdog the moment the buyer
  // lands on their dashboard.
  async function verifySignupOtp(pendingId: string, code: string) {
    const { data } = await api.post('/auth/signup/verify', { pendingId, code });
    setAccessToken(data.accessToken);
    setUser(data.user);
    setSessionHint(true);
    markActivity(true);
    markSynced();
  }

  // Asks for a fresh code. The previous one stops working immediately.
  // Deliberately does NOT touch the idle clock: no session exists yet.
  async function resendSignupOtp(pendingId: string): Promise<PendingSignup> {
    const { data } = await api.post('/auth/signup/resend', { pendingId });
    return data.pendingSignup;
  }

  // -------------------------------------------------------------------------
  // Logout
  // -------------------------------------------------------------------------
  async function logout() {
    try {
      await api.post('/auth/logout');
    } catch {
      // Even if the API call fails, clear local state
    }
    setAccessToken(null);
    setUser(null);
    setSessionHint(false);
    clearActivity();
    switchMode('SELL');
  }

  // -------------------------------------------------------------------------
  // Update user (after profile changes)
  // -------------------------------------------------------------------------
  function updateUser(updatedUser: User) {
    setUser(updatedUser);
  }

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser, loading, login, startPhoneSignIn, verifyPhoneSignIn, signInWithGoogle,
        signup, verifySignupOtp, resendSignupOtp, logout, updateUser,
        accountRole: user?.role ?? null, mode: buying ? 'BUY' : 'SELL', switchMode,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// Custom hook — cleaner than useContext(AuthContext) everywhere
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
