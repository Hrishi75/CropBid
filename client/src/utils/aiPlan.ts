// =============================================================================
// aiPlan: is the AI plan open, and has this account asked to be told?
// =============================================================================
// Read from GET /api/ai-plan, so opening it is the server's decision and no page
// keeps a copy (server/src/utils/aiPlan.ts). Anything but a plain "open: true"
// is locked, a failed read included: the server refuses the AI parts anyway, and
// a lock is the honest thing to show when we cannot tell.
//
// One copy for the whole page, held against the account it was read for, so the
// menu, a form and a card agree, and the next person to sign in does not see
// the last one's answer.
// =============================================================================

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../lib/axios';

interface AiPlan {
  open: boolean;
  interested: boolean;
}

interface Held extends AiPlan {
  userId: string;
  failed: boolean;
}

let held: Held | null = null;
let asking: string | null = null;
const listeners = new Set<() => void>();

function hold(next: Held) {
  held = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => held;

function load(userId: string) {
  if (asking === userId || (held?.userId === userId && !held.failed)) return;
  asking = userId;
  api.get<AiPlan>('/ai-plan')
    .then(({ data }) => {
      if (asking === userId) hold({ userId, open: data.open === true, interested: data.interested === true, failed: false });
    })
    .catch(() => {
      if (asking === userId) hold({ userId, open: false, interested: false, failed: true });
    })
    .finally(() => { if (asking === userId) asking = null; });
}

export function useAiPlan() {
  const { user } = useAuth();
  // Households have no AI parts, and the server has no answer for them.
  const userId = user && (user.role === 'FARMER' || user.role === 'BUYER') ? user.id : null;
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => { if (userId) load(userId); }, [userId]);

  const mine = userId && state?.userId === userId ? state : null;

  /** Throws when it was not saved, so the card can say so. */
  const setInterested = useCallback(async (interested: boolean) => {
    if (!userId) return;
    const { data } = await api.put<AiPlan>('/ai-plan/interest', { interested });
    // Only if it is still the same person's page.
    if (held?.userId === userId) hold({ userId, open: data.open === true, interested: data.interested === true, failed: false });
  }, [userId]);

  return {
    loading: userId !== null && !mine,
    open: mine?.open ?? false,
    interested: mine?.interested ?? false,
    setInterested,
  };
}
