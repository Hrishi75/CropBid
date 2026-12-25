// =============================================================================
// DoorSpotField: "I'm at this address now, save the exact spot"
// =============================================================================
// Under the address at checkout. What it saves and why is in utils/doorSpot. The
// app has the same one (mobile/src/components/DoorSpotField.tsx), and the three
// things it is careful about are the same: it is optional and says so, a spot
// stops counting when the address changes and that is said, and it can be seen
// on a map before the order is placed.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { findDoor, mapUrl, spotFor, type DoorSpot, type SpotAnswer } from '../../utils/doorSpot';

export function DoorSpotField({ city, at, spot, keptAs, onChange, onLooking }: {
  city: string;
  /** doorKey of the address as it is typed now, '' while it is not whole. */
  at: string;
  spot: DoorSpot | null;
  /** The saved address it is kept with, for next time. */
  keptAs?: string;
  onChange: (spot: DoorSpot | null) => void;
  /** So that whatever would send the address waits for the answer. */
  onLooking: (looking: boolean) => void;
}) {
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<SpotAnswer['kind'] | 'no address' | null>(null);
  const left = useRef<AbortController | null>(null);
  useEffect(() => () => { left.current?.abort(); }, []);

  const here = spotFor(spot, at);

  async function press() {
    if (at === '') { setProblem('no address'); return; }
    const mine = new AbortController();
    left.current = mine;
    setProblem(null);
    setLooking(true);
    onLooking(true);
    const got = await findDoor(city, mine.signal);
    if (mine.signal.aborted) return;
    setLooking(false);
    onLooking(false);
    // For the address as it was when they pressed, which is what they meant.
    if (got.kind === 'found') onChange({ ...got.spot, metres: got.metres, at });
    else setProblem(got.kind);
  }

  if (here) {
    return (
      <div role="status" className="lz-outside" style={{ marginTop: 0 }}>
        <strong>Exact spot saved</strong>
        <p className="cb-small" style={{ margin: '4px 0 8px', color: 'var(--cb-ink-2)' }}>
          {here.metres ? `Sure to about ${here.metres} metres. ` : ''}
          We will come to this spot, and call if we cannot find the door.
          {keptAs ? ` Kept with "${keptAs}" in your saved addresses, so you do this only once.` : ''}
        </p>
        <a className="cb-btn cb-btn-ghost cb-btn-sm" href={mapUrl(here)} target="_blank" rel="noreferrer">See it on the map</a>{' '}
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>Remove it</Button>
      </div>
    );
  }

  const trouble = problem === 'no address' ? 'Write the address and PIN code first, then press this.'
    : problem === 'refused' ? 'Location is not allowed for CropBid in this browser. That is fine: we will use the address you wrote.'
    : problem === 'far' ? `You are not in ${city} right now. Save the spot when you are at the address, or skip this.`
    : problem ? 'This device could not find the exact spot. A phone usually can. Or skip this, and we will use the address you wrote.'
    : spot && at !== '' && !looking ? 'You changed the address, so its exact spot is left out. Press again if you are there now.'
    : null;

  return (
    <div>
      <Button variant="ghost" onClick={press} disabled={looking}>
        {looking ? 'Finding the exact spot…' : "I'm at this address now, save the exact spot"}
      </Button>
      {trouble && <p role="status" className="cb-small" style={{ margin: '8px 0 0', color: 'var(--cb-ember)' }}>{trouble}</p>}
      <p className="cb-field-hint">
        Optional. It takes us to your door without calling you. Only CropBid sees it, never the shop.
        Skip it if you are ordering for someone else.
      </p>
    </div>
  );
}
