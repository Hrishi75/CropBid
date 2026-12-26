// =============================================================================
// aiPlan: is the AI plan open, and has this account asked to be told?
// =============================================================================
// Read from GET /api/ai-plan, so opening it is the server's decision and no page
// keeps a copy (server/src/utils/aiPlan.ts). Anything but a plain "open: true"
// is locked, a failed read included: the server refuses the AI parts anyway, and
// a lock is the honest thing to show when we cannot tell.
//
// The menu, a form and a card share one answer, held against the account it was
// read for and looked at again as pages open and when the tab comes back to the
// front (utils/aiPlanStore.ts). Mirrors mobile/src/lib/aiPlan.ts.
// =============================================================================

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext';
import { heldAiPlan, readAiPlan, saveAiPlanInterest, subscribeAiPlan } from './aiPlanStore';

export function useAiPlan() {
  const { user } = useAuth();
  // Households have no AI parts, and the server has no answer for them.
  const userId = user && (user.role === 'FARMER' || user.role === 'BUYER') ? user.id : null;
  const state = useSyncExternalStore(subscribeAiPlan, heldAiPlan, heldAiPlan);

  useEffect(() => {
    if (!userId) return;
    readAiPlan(userId);
    const look = () => { if (document.visibilityState === 'visible') readAiPlan(userId); };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [userId]);

  const mine = userId && state?.userId === userId ? state : null;

  /** Throws when it was not saved, so the card can say so. */
  const setInterested = useCallback(
    async (interested: boolean) => { if (userId) await saveAiPlanInterest(userId, interested); },
    [userId],
  );

  return {
    loading: userId !== null && !mine,
    open: mine?.open ?? false,
    interested: mine?.interested ?? false,
    setInterested,
  };
}
