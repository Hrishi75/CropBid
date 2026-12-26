// =============================================================================
// aiPlan: is the AI plan open, and has this account asked to be told?
// =============================================================================
// From GET /ai-plan, because an installed app lives for months: opening the plan
// has to be the server's decision, not a new build's. Anything but a plain
// "open: true" is locked, a failed read included, since the server refuses the
// AI helper anyway (server/src/utils/aiPlan.ts).
//
// Read again each time the screen comes to the front, with the old answer still
// showing, so a choice can be saved while that read is on its way. A read that
// started before the save is dropped: landing late, it would put the button back
// to what it was. Mirrors client/src/utils/aiPlanStore.ts.
// =============================================================================

import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { getAiPlan, setAiPlanInterest } from '../api/endpoints';

export function useAiPlan() {
  const [plan, setPlan] = useState<{ open: boolean; interested: boolean } | null>(null);

  // Moves on when a read starts, when a save starts and when a save ends. An
  // answer counts only if nothing has happened since it was asked for.
  const turn = useRef(0);

  const read = useCallback(() => {
    const mine = ++turn.current;
    getAiPlan()
      .then((p) => {
        if (mine === turn.current) setPlan({ open: p.open === true, interested: p.interested === true });
      })
      // Keep what we already know; with nothing known, it is locked.
      .catch(() => {
        if (mine === turn.current) setPlan((held) => held ?? { open: false, interested: false });
      });
  }, []);

  useFocusEffect(useCallback(() => { read(); }, [read]));

  /** Throws when it was not saved, so the card can say so. */
  const setInterested = useCallback(async (interested: boolean) => {
    const mine = ++turn.current;
    try {
      const p = await setAiPlanInterest(interested);
      // A read started during the save may have looked before it was stored, so
      // this answer wins over that one.
      turn.current += 1;
      setPlan({ open: p.open === true, interested: p.interested === true });
    } catch (err) {
      // It may have been saved with only the answer lost, so look.
      if (mine === turn.current) read();
      throw err;
    }
  }, [read]);

  return {
    loading: plan === null,
    open: plan?.open ?? false,
    interested: plan?.interested ?? false,
    setInterested,
  };
}
