// =============================================================================
// aiPlan: is the AI plan open, and has this account asked to be told?
// =============================================================================
// From GET /ai-plan, because an installed app lives for months: opening the plan
// has to be the server's decision, not a new build's. Anything but a plain
// "open: true" is locked, a failed read included, since the server refuses the
// AI helper anyway (server/src/utils/aiPlan.ts).
//
// Read again each time the screen comes to the front. Mirrors
// client/src/utils/aiPlan.ts.
// =============================================================================

import { useCallback, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { getAiPlan, setAiPlanInterest } from '../api/endpoints';

export function useAiPlan() {
  const [plan, setPlan] = useState<{ open: boolean; interested: boolean } | null>(null);

  useFocusEffect(
    useCallback(() => {
      let on = true;
      getAiPlan()
        .then((p) => { if (on) setPlan({ open: p.open === true, interested: p.interested === true }); })
        // Keep what we already know; with nothing known, it is locked.
        .catch(() => { if (on) setPlan((held) => held ?? { open: false, interested: false }); });
      return () => { on = false; };
    }, []),
  );

  /** Throws when it was not saved, so the card can say so. */
  const setInterested = useCallback(async (interested: boolean) => {
    const p = await setAiPlanInterest(interested);
    setPlan({ open: p.open === true, interested: p.interested === true });
  }, []);

  return {
    loading: plan === null,
    open: plan?.open ?? false,
    interested: plan?.interested ?? false,
    setInterested,
  };
}
