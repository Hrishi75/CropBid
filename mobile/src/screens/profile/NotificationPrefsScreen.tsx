// =============================================================================
// NotificationPrefsScreen: what we send to this phone
// =============================================================================
// SHOWS WHAT IS REALLY HAPPENING. A switch is on only when the account wants
// it AND this phone may show it (lib/phoneAlerts), so one turned off in
// Android's own settings reads as off here too, and is read again when they
// come back from there. Android can block the whole app or just one kind, and
// neither can be undone from here, so turning one on leads to the right page.
//
// Two switches, because two kinds are sent. There was a third, for price
// alerts, which nothing has ever sent.
// =============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Mono } from '../../components/buyerKit';
import { errorMessage } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { Alert } from '../../lib/alert';
import { chooseAlerts, currentAlerts, type AlertChoice, type AlertState } from '../../lib/phoneAlerts';
import { openKindSettings } from '../../lib/push';
import { colors, design, font, radius, spacing } from '../../theme';

export default function NotificationPrefsScreen() {
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const { user, refreshUser } = useAuth();
  const [alerts, setAlerts] = useState<AlertState | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (user) setAlerts(await currentAlerts(user));
  }, [user]);

  useEffect(() => {
    void load();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void load(); });
    return () => sub.remove();
  }, [load]);

  // Written on every change: there is no save button, so somebody who backs
  // out straight away keeps the choice. The switch moves at once and goes back
  // if it could not be saved.
  async function set(key: keyof AlertChoice, value: boolean) {
    if (!user || !alerts || saving) return;
    if (value && alerts.muted[key]) {
      Alert.alert(
        t('Turned off in your phone settings'),
        t('Your phone is set not to show this kind from CropBid. Turn it on there and it will work again.'),
        [
          { text: t('Not now'), style: 'cancel' },
          { text: t('Open settings'), onPress: () => { void openKindSettings(key); } },
        ],
      );
      return;
    }
    const before = alerts;
    const other = key === 'updates' ? 'offers' : 'updates';
    setAlerts({ ...alerts, [key]: value });
    setSaving(true);
    try {
      const result = await chooseAlerts(user.id, {
        [key]: value,
        // Saved as shown, except a kind Android is hiding: that reads as off
        // here without the person having said so.
        ...(alerts.muted[other] ? {} : { [other]: alerts[other] }),
      });
      if (result === 'blocked') {
        setAlerts(before);
        Alert.alert(
          t('Notifications are off for CropBid'),
          t('Your phone is not letting CropBid show notifications. You can allow it in your phone settings.'),
          [
            { text: t('Not now'), style: 'cancel' },
            { text: t('Open settings'), onPress: () => { void Linking.openSettings(); } },
          ],
        );
      } else if (result !== 'left') {
        await refreshUser().catch(() => {});
      }
    } catch (e) {
      setAlerts(before);
      Alert.alert(t('Could not save that'), errorMessage(e, t('Check your connection and try again.')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
    >
      <View style={styles.pad}>
        <Row
          label={t('Order and deal updates')}
          hint={t('An order on its way, an offer answered, a payment due.')}
          value={alerts?.updates ?? false}
          disabled={!alerts || saving}
          onChange={(v) => set('updates', v)}
        />
        <Row
          label={t('Offers and new shops')}
          hint={t('Twice a week at most. Off unless you turn it on.')}
          value={alerts?.offers ?? false}
          disabled={!alerts || saving}
          onChange={(v) => set('offers', v)}
        />

        <View style={styles.note}>
          <Mono style={styles.noteLabel}>{t('WHAT THESE COVER')}</Mono>
          <Text style={styles.noteText}>
            {t('These are the notifications your phone shows. Order and deal updates stay in Activity whatever you choose here, and emails about your account, such as a password reset, are separate.')}
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}

function Row({
  label, hint, value, disabled, onChange,
}: { label: string; hint: string; value: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowHint}>{hint}</Text>
      </View>
      <Switch
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        accessibilityLabel={label}
        trackColor={{ false: design.line, true: colors.sage }}
        thumbColor={colors.surface}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: design.bg },
  pad: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    backgroundColor: design.paper,
    borderWidth: 1, borderColor: design.line, borderRadius: radius.md,
    paddingHorizontal: spacing.md, paddingVertical: 13,
    marginBottom: spacing.sm,
  },
  rowText: { flex: 1 },
  rowLabel: { fontFamily: font.sansMed, fontSize: 15, color: design.ink },
  rowHint: { fontFamily: font.sans, fontSize: 12.5, lineHeight: 18, color: design.ink3, marginTop: 2 },

  note: {
    marginTop: spacing.lg,
    borderLeftWidth: 3, borderLeftColor: colors.wheat,
    paddingLeft: spacing.md,
  },
  noteLabel: { fontSize: 9, letterSpacing: 0.8, color: design.ink3 },
  noteText: { fontFamily: font.sans, fontSize: 13, lineHeight: 20, color: design.ink3, marginTop: 4 },
});
