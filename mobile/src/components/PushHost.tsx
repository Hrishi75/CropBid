// =============================================================================
// PushHost: phone notifications, for as long as the app is open
// =============================================================================
// Mounted once beside the navigator. Three jobs:
//   - keep what is sent to this phone matched to who is signed in on it
//   - show the card once to an account this phone has not asked yet
//   - open Activity when a notification is tapped
// Does nothing in a build that cannot receive them (lib/push).
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { onPushTap, pushAvailable } from '../lib/push';
import { answerNotNow, chooseAlerts, hasAnswered, syncPhone } from '../lib/phoneAlerts';
import { errorMessage } from '../api/client';
import { Alert } from '../lib/alert';
import i18n from '../i18n';
import { AlertsCard } from './AlertsCard';

// Long enough for the screen behind to have drawn, so the card arrives over
// the app they have just joined rather than over a blank page.
const CARD_DELAY_MS = 1200;

export function PushHost({ inApp, onOpenActivity }: {
  /** Signed in, past the phone number and the application, with the screens up. */
  inApp: boolean;
  onOpenActivity: () => void;
}) {
  const { user, refreshUser } = useAuth();
  const userId = user?.id ?? null;
  const [asking, setAsking] = useState<string | null>(null);
  const [tapped, setTapped] = useState<Record<string, unknown> | null>(null);

  // Who this phone's alerts are for. Again whenever the app is opened, so a
  // sign-out made with no signal is caught up with.
  useEffect(() => {
    if (!pushAvailable) return;
    void syncPhone(userId);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void syncPhone(userId);
    });
    return () => sub.remove();
  }, [userId]);

  useEffect(() => {
    if (!pushAvailable || !inApp || !userId) return;
    let here = true;
    const timer = setTimeout(async () => {
      if (!(await hasAnswered(userId)) && here) setAsking(userId);
    }, CARD_DELAY_MS);
    return () => { here = false; clearTimeout(timer); };
  }, [inApp, userId]);

  // Held until somebody is signed in and the screens are up, because the tap
  // may be what started the app. Dropped if it was for another account: a
  // notification can still be sitting in the tray after they have signed out.
  useEffect(() => onPushTap(setTapped), []);
  const refreshing = useRef(false);
  useEffect(() => {
    if (!tapped || !userId || !inApp) return;
    if (tapped.userId !== userId) {
      setTapped(null);
      return;
    }
    // A decision on an application changes which app they get, and new screens
    // replace the old ones with anything open on them. So the account is read
    // first, and the tap waits, `inApp` going false and true again on the way.
    if (tapped.type === 'PARTNER_APPLICATION') {
      if (refreshing.current) return;
      refreshing.current = true;
      void refreshUser().catch(() => {}).finally(() => {
        refreshing.current = false;
        setTapped((t) => t && { ...t, type: null });
      });
      return;
    }
    setTapped(null);
    onOpenActivity();
  }, [tapped, userId, inApp, refreshUser, onOpenActivity]);

  if (!user || asking !== user.id) return null;

  return (
    <AlertsCard
      visible
      offersOn={user.pushOffers === true}
      onNotNow={() => { setAsking(null); void answerNotNow(user.id); }}
      onAllow={async (offers) => {
        try {
          const result = await chooseAlerts(user.id, { updates: true, offers });
          // Only their own card: somebody else's may be up by now.
          setAsking((a) => (a === user.id ? null : a));
          if (result === 'left') return;
          // They said no to Android's popup. That is an answer too.
          if (result === 'blocked') await answerNotNow(user.id);
          else await refreshUser().catch(() => {});
        } catch (e) {
          // Not saved, so the card stays and can be pressed again.
          Alert.alert(i18n.t('Could not turn on notifications'), errorMessage(e, i18n.t('Check your connection and try again.')));
        }
      }}
    />
  );
}
