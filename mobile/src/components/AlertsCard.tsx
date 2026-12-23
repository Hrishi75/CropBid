// =============================================================================
// AlertsCard: "Get updates on this phone?", once, the first time an account is on a phone
// =============================================================================
// Our own card before Android's popup, for two reasons. Android asks once and a
// no is close to final, so it should come after the person knows what it is
// for. And Android's question covers everything, while offers are a separate
// yes: that switch starts OFF and nothing but a tap here turns it on.
//
// Not now is a full answer and is remembered. The switches stay in Profile,
// Notifications.
// =============================================================================

import React, { useState } from 'react';
import { Modal, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { PressScale } from './motion';
import { IconBell2 } from './icons';
import { colors, design, font } from '../theme';

export function AlertsCard({ visible, offersOn, onAllow, onNotNow }: {
  visible: boolean;
  /** They already said yes to offers, on another phone. */
  offersOn: boolean;
  onAllow: (offers: boolean) => Promise<void>;
  onNotNow: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [offers, setOffers] = useState(offersOn);
  const [busy, setBusy] = useState(false);

  async function allow() {
    if (busy) return;
    setBusy(true);
    try {
      await onAllow(offers);
    } finally {
      setBusy(false);
    }
  }

  return (
    // No tapping outside to close: that would be an answer nobody meant to
    // give, and this is asked only once.
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onNotNow}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { marginBottom: Math.max(insets.bottom, 12) }]}>
          <View style={styles.bell}><IconBell2 size={22} stroke={colors.forest} /></View>
          <Text style={styles.title}>{t('Get updates on this phone?')}</Text>

          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{t('Order and deal updates')}</Text>
              <Text style={styles.rowHint}>{t('An order on its way, an offer answered, a payment due.')}</Text>
            </View>
          </View>
          <View style={[styles.row, styles.rowLast]}>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{t('Offers and new shops')}</Text>
              <Text style={styles.rowHint}>{t('Twice a week at most. Off unless you turn it on.')}</Text>
            </View>
            <Switch
              value={offers}
              onValueChange={setOffers}
              accessibilityLabel={t('Offers and new shops')}
              trackColor={{ false: design.line, true: colors.sage }}
              thumbColor={colors.surface}
            />
          </View>

          <PressScale onPress={allow} scaleTo={0.97} cardStyle={[styles.primary, busy && styles.busy]}>
            <Text style={styles.primaryText}>{t('Turn on notifications')}</Text>
          </PressScale>
          <PressScale onPress={busy ? undefined : onNotNow} scaleTo={0.97} cardStyle={styles.later}>
            <Text style={styles.laterText}>{t('Not now')}</Text>
          </PressScale>
          <Text style={styles.foot}>{t('You can change this any time in You, then Notifications.')}</Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 12, backgroundColor: 'rgba(20,20,15,0.45)' },
  card: { backgroundColor: design.paper, borderRadius: 26, padding: 20 },
  bell: {
    width: 44, height: 44, borderRadius: 22, marginBottom: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: design.mint,
  },
  title: { fontFamily: font.sansSemi, fontSize: 20, letterSpacing: -0.3, color: design.ink, marginBottom: 8 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: design.line,
  },
  rowLast: { borderBottomWidth: 0, marginBottom: 8 },
  rowText: { flex: 1 },
  rowLabel: { fontFamily: font.sansMed, fontSize: 15, color: design.ink },
  rowHint: { fontFamily: font.sans, fontSize: 13, lineHeight: 18, color: design.ink2, marginTop: 2 },
  primary: { backgroundColor: colors.forest, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  busy: { opacity: 0.7 },
  primaryText: { fontFamily: font.sansSemi, fontSize: 15, color: colors.surface },
  later: { paddingVertical: 14, alignItems: 'center' },
  laterText: { fontFamily: font.sansSemi, fontSize: 14, color: design.ink2 },
  foot: { fontFamily: font.sans, fontSize: 12, color: design.ink3, textAlign: 'center' },
});
