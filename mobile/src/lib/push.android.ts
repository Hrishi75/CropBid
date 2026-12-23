// =============================================================================
// Phone notifications on Android
// =============================================================================
// Expo gives the phone an address; the server sends to it (push.service).
//
// Off unless the build was given Firebase's google-services.json (see
// app.config.js): without it Google hands out no address, so there is nothing
// to offer.
// =============================================================================

import Constants from 'expo-constants';
import { Linking } from 'react-native';
import i18n from '../i18n';
import type { PushKind, PushPermission } from './push';

export type { PushKind, PushPermission } from './push';

type NotificationsModule = typeof import('expo-notifications');

// Required lazily and guarded, like Google sign-in: Expo Go has no native half
// for this, and an import that throws would take the whole app down.
function load(): NotificationsModule | null {
  if (Constants.expoConfig?.extra?.push !== true) return null;
  try {
    const n = require('expo-notifications') as NotificationsModule;
    // With the app open: show it all the same. An order on its way matters as
    // much to somebody looking at the shelf.
    n.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false,
      }),
    });
    return n;
  } catch {
    return null;
  }
}

const n = load();

export const pushAvailable: boolean = n !== null;

// The two kinds, which the person can also switch apart in Android's own
// settings. The ids are the server's PushChannel: a push naming a channel the
// phone does not have is not shown at all. Must exist BEFORE Android is asked
// for permission, or Android 13 and later never shows its popup. Making one
// again only renames it: a kind the person switched off stays off.
async function ensureChannels(): Promise<void> {
  if (!n) return;
  const { HIGH, DEFAULT } = n.AndroidImportance;
  await n.setNotificationChannelAsync('updates', { name: i18n.t('Order and deal updates'), importance: HIGH });
  await n.setNotificationChannelAsync('offers', { name: i18n.t('Offers and new shops'), importance: DEFAULT });
}

export async function pushPermission(): Promise<PushPermission> {
  if (!n) return 'denied';
  const p = await n.getPermissionsAsync();
  return p.granted ? 'granted' : p.canAskAgain ? 'ask' : 'denied';
}

export async function askPushPermission(): Promise<boolean> {
  if (!n) return false;
  await ensureChannels();
  return (await n.requestPermissionsAsync()).granted;
}

export async function mutedKinds(): Promise<Record<PushKind, boolean>> {
  if (!n) return { updates: false, offers: false };
  // No channel yet, or an Android too old to have them: nothing is muted.
  const muted = async (kind: PushKind) =>
    (await n.getNotificationChannelAsync(kind).catch(() => null))?.importance === n.AndroidImportance.NONE;
  const [updates, offers] = await Promise.all([muted('updates'), muted('offers')]);
  return { updates, offers };
}

export async function openKindSettings(kind: PushKind): Promise<void> {
  try {
    await Linking.sendIntent('android.settings.CHANNEL_NOTIFICATION_SETTINGS', [
      { key: 'android.provider.extra.APP_PACKAGE', value: Constants.expoConfig?.android?.package ?? '' },
      { key: 'android.provider.extra.CHANNEL_ID', value: kind },
    ]);
  } catch {
    // Not every maker's phone has that page. The app's own page leads to it.
    await Linking.openSettings();
  }
}

// Long enough for a slow connection, short enough that a phone that never
// answers does not hold up the next account's turn (lib/phoneAlerts).
const TOKEN_TIMEOUT_MS = 20_000;

export async function getPushToken(): Promise<string | null> {
  if (!n) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await ensureChannels();
    // Expo is told about a changed address by the library itself after this.
    return await Promise.race([
      n.getExpoPushTokenAsync().then((t) => t.data),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), TOKEN_TIMEOUT_MS);
      }),
    ]);
  } catch (e) {
    // No signal, or no Google Play services. The next launch tries again.
    console.warn('[push] no address', e instanceof Error ? e.message : e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function onPushTap(tapped: (data: Record<string, unknown>) => void): () => void {
  if (!n) return () => {};
  const handle = (r: import('expo-notifications').NotificationResponse) => {
    // Forgotten once read, or it would be answered again on the next start.
    n.clearLastNotificationResponse();
    tapped((r.notification.request.content.data ?? {}) as Record<string, unknown>);
  };
  const opened = n.getLastNotificationResponse();
  if (opened) handle(opened);
  const sub = n.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}
