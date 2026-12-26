// =============================================================================
// aiPlanStore: the one copy of GET /api/ai-plan the whole page shares
// =============================================================================
// Kept apart from the hook (utils/aiPlan.ts) so AuthContext can clear it when a
// session ends without the two files importing each other.
//
// THE CHOICE CAN CHANGE SOMEWHERE ELSE: the same account can press "Tell me when
// it's ready" in the app. So the copy is read again once it is half a minute
// old, and forgotten when the person signs out.
//
// AN OLD ANSWER MUST NOT UNDO A NEW CHOICE. `turn` moves on when a save starts,
// when it ends, and at sign-out, and an answer asked for in an earlier turn is
// dropped. Without it a slow read, landing after a save, put the button back.
// =============================================================================

import api from '../lib/axios';

export interface AiPlan {
  open: boolean;
  interested: boolean;
}

interface Held extends AiPlan {
  userId: string;
  /** When it was read; 0 when the read failed, so the next look tries again. */
  at: number;
}

const FRESH_MS = 30_000;

let held: Held | null = null;
let turn = 0;
/** The turn a read is on its way for, so a page full of locks asks once. */
let reading: number | null = null;
const listeners = new Set<() => void>();

function hold(next: Held | null) {
  held = next;
  listeners.forEach((l) => l());
}

export function subscribeAiPlan(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const heldAiPlan = () => held;

/** Ask the server, unless the copy we have is this account's and still fresh. */
export function readAiPlan(userId: string) {
  if (reading === turn) return;
  if (held?.userId === userId && Date.now() - held.at < FRESH_MS) return;
  const mine = turn;
  reading = mine;
  api.get<AiPlan>('/ai-plan')
    .then(({ data }) => {
      if (mine === turn) hold({ userId, open: data.open === true, interested: data.interested === true, at: Date.now() });
    })
    .catch(() => {
      // Keep what we already know about them; with nothing known, it is locked.
      if (mine === turn && held?.userId !== userId) hold({ userId, open: false, interested: false, at: 0 });
    })
    .finally(() => { if (reading === mine) reading = null; });
}

/** Throws when it was not saved. */
export async function saveAiPlanInterest(userId: string, interested: boolean) {
  const mine = ++turn;
  try {
    const { data } = await api.put<AiPlan>('/ai-plan/interest', { interested });
    if (mine !== turn) return; // signed out, or pressed again since
    turn += 1;
    hold({ userId, open: data.open === true, interested: data.interested === true, at: Date.now() });
  } catch (err) {
    // It may have been saved with only the answer lost, so look.
    if (mine === turn) {
      turn += 1;
      if (held) held = { ...held, at: 0 };
      readAiPlan(userId);
    }
    throw err;
  }
}

/** The session ended, or another account took over. */
export function forgetAiPlan() {
  turn += 1;
  hold(null);
}
