// =============================================================================
// AiPlanCard and AiLocked: the AI parts, shown but locked
// =============================================================================
// The AI helper and speaking to fill in a form are off, and coming soon as a
// paid plan (the user's call, 2026-12-26). They stay on screen with a lock, and
// opening one says what it will do.
//
// NOTHING HERE MAY READ AS A PURCHASE. There is no plan to buy and no price, so
// there is no "Subscribe" button: the one action is "Tell me when it's ready",
// which is what the server can really do (services/aiPlan.service.ts). And it is
// all in the future tense, because neither part can be used today.
// =============================================================================

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { useAiPlan } from '../../utils/aiPlan';
import { Button } from '../ui/Button';

export type AiFeature = 'helper' | 'voice';

export function LockIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0 }}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function useCopy(feature: AiFeature): { title: string; body: string } {
  const { t } = useTranslation();
  const { user } = useAuth();
  if (feature === 'voice') {
    return {
      title: t('Say it instead of typing'),
      body: t('Speak, and the form will fill itself in. You will check it before it is posted.'),
    };
  }
  return {
    title: t('An AI helper that bargains for you'),
    body: user?.role === 'BUYER'
      ? t('You will set the most you will pay. It will answer sellers for you, push for a better price, and never go above your limit.')
      : t('You will set your lowest price. It will answer buyers for you, push for a better price, and never go below your limit.'),
  };
}

/** What it will do, that it is not here yet, and "Tell me when it's ready". */
export function AiPlanCard({ feature }: { feature: AiFeature }) {
  const { t } = useTranslation();
  const { title, body } = useCopy(feature);
  const { interested, setInterested } = useAiPlan();
  const [saving, setSaving] = useState(false);

  async function answer(next: boolean) {
    setSaving(true);
    try {
      await setInterested(next);
    } catch {
      toast.error(t('Could not save that. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="cb-card" style={{ padding: 24, maxWidth: 560 }}>
      <div className="cb-small" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600, color: 'var(--cb-ember)' }}>
        <LockIcon />
        {t('Coming soon as a paid plan')}
      </div>
      <div style={{ fontSize: 20, fontWeight: 600, marginTop: 10, letterSpacing: '-0.01em' }}>{title}</div>
      <p style={{ margin: '8px 0 0', fontSize: 14.5, lineHeight: 1.6, color: 'var(--cb-ink-2)' }}>{body}</p>
      <p className="cb-small" style={{ margin: '10px 0 0', color: 'var(--cb-ink-3)' }}>
        {t('There is nothing to pay now, and everything else on CropBid works without it.')}
      </p>

      <div aria-live="polite" style={{ marginTop: 18, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        {interested ? (
          <>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--cb-forest)' }}>
              ✓ {t('Done. We will tell you once, when it is ready.')}
            </span>
            <Button type="button" variant="ghost" onClick={() => answer(false)} loading={saving}>
              {t('Take me off the list')}
            </Button>
          </>
        ) : (
          <Button type="button" onClick={() => answer(true)} loading={saving}>
            {t("Tell me when it's ready")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** A locked button inside a form. Pressing it opens the card under it, so a
 *  half-filled form is never left behind. */
export function AiLocked({ feature, label }: { feature: AiFeature; label?: string }) {
  const { t } = useTranslation();
  const { title } = useCopy(feature);
  const [shown, setShown] = useState(false);
  const cardId = useId();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-expanded={shown}
        aria-controls={cardId}
        style={{
          display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
          padding: '14px 16px', border: '1px solid var(--cb-line)', borderRadius: 8,
          background: 'var(--cb-paper-2)', color: 'inherit', font: 'inherit', cursor: 'pointer',
        }}
      >
        <LockIcon size={18} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{label ?? title}</span>
          <span className="cb-small" style={{ display: 'block', color: 'var(--cb-ink-3)', marginTop: 2 }}>
            {t('Coming soon as a paid plan')}
          </span>
        </span>
        <span aria-hidden style={{ color: 'var(--cb-ink-3)' }}>{shown ? '−' : '+'}</span>
      </button>
      <div id={cardId} hidden={!shown}>
        {shown && <AiPlanCard feature={feature} />}
      </div>
    </div>
  );
}
