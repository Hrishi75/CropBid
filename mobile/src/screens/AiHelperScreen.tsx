// =============================================================================
// AiHelperScreen: the AI helper, locked until the paid plan opens
// =============================================================================
// Coming soon as a paid plan (the user's call, 2026-12-26). It says what the
// helper will do and offers one thing, "Tell me when it's ready".
//
// THERE IS NO PRICE AND NO "SUBSCRIBE" HERE, because there is nothing to buy: a
// purchase button that leads nowhere is broken to the person and to Google's
// reviewers. When there is a plan, selling it inside this app means Google
// Play's own billing (docs/play-store-launch.md), not Razorpay.
//
// Once the server says the plan is open, this is the settings screen it always
// was (buyer/BriefScreen).
// =============================================================================

import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import BriefScreen from './buyer/BriefScreen';
import { Button } from '../components/ui';
import { IconAgent, IconArrowLeft, IconCheck, IconLock } from '../components/icons';
import { useAuth } from '../context/AuthContext';
import { Alert } from '../lib/alert';
import { useAiPlan } from '../lib/aiPlan';
import { colors, design, font } from '../theme';

export default function AiHelperScreen() {
  const { t } = useTranslation();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { loading, open, interested, setInterested } = useAiPlan();
  const [saving, setSaving] = useState(false);

  if (open) return <BriefScreen />;

  async function answer(next: boolean) {
    setSaving(true);
    try {
      await setInterested(next);
    } catch {
      Alert.alert(t('Could not save that. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 40, paddingHorizontal: 20 }}
    >
      <Pressable
        onPress={() => nav.goBack()}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('Back')}
        style={styles.back}
      >
        <IconArrowLeft size={19} stroke={design.ink} />
      </Pressable>

      {loading ? (
        <ActivityIndicator color={colors.forest} style={{ marginTop: 60 }} />
      ) : (
        <>
          <View style={styles.iconTile}><IconAgent size={26} stroke={colors.forest} /></View>
          <View style={styles.soon}>
            <IconLock size={14} stroke={colors.ember} />
            <Text style={styles.soonText}>{t('Coming soon as a paid plan')}</Text>
          </View>
          <Text style={styles.h1}>{t('An AI helper that bargains for you')}</Text>
          <Text style={styles.body}>
            {user?.role === 'BUYER'
              ? t('You will set the most you will pay. It will answer sellers for you, push for a better price, and never go above your limit.')
              : t('You will set your lowest price. It will answer buyers for you, push for a better price, and never go below your limit.')}
          </Text>
          <Text style={styles.note}>
            {t('There is nothing to pay now, and everything else on CropBid works without it.')}
          </Text>

          <View style={{ marginTop: 24 }}>
            {interested ? (
              <>
                <View style={styles.done} accessibilityLiveRegion="polite">
                  <IconCheck size={18} stroke={colors.forest} />
                  <Text style={styles.doneText}>{t('Done. We will tell you once, when it is ready.')}</Text>
                </View>
                <Pressable
                  onPress={() => answer(false)}
                  disabled={saving}
                  hitSlop={8}
                  accessibilityRole="button"
                  style={styles.undo}
                >
                  <Text style={[styles.undoText, saving && { opacity: 0.5 }]}>{t('Take me off the list')}</Text>
                </Pressable>
              </>
            ) : (
              <Button label={t("Tell me when it's ready")} onPress={() => answer(true)} loading={saving} />
            )}
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: design.bg },
  back: {
    width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
    backgroundColor: design.paper, borderWidth: 1, borderColor: design.line,
  },
  iconTile: {
    width: 52, height: 52, borderRadius: 16, marginTop: 22,
    alignItems: 'center', justifyContent: 'center', backgroundColor: design.mint,
  },
  soon: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 18 },
  soonText: { flexShrink: 1, fontFamily: font.sansSemi, fontSize: 13.5, color: colors.ember },
  h1: { marginTop: 8, fontFamily: font.sansBold, fontSize: 25, letterSpacing: -0.6, color: design.ink },
  body: { marginTop: 10, fontFamily: font.sans, fontSize: 15.5, lineHeight: 23, color: design.ink2 },
  note: { marginTop: 12, fontFamily: font.sans, fontSize: 13.5, lineHeight: 20, color: design.ink3 },
  done: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: design.mint, borderRadius: 14, padding: 14 },
  doneText: { flex: 1, fontFamily: font.sansSemi, fontSize: 14.5, lineHeight: 20, color: colors.forest },
  undo: { alignSelf: 'center', paddingVertical: 14 },
  undoText: { fontFamily: font.sansMed, fontSize: 14, color: design.ink3, textDecorationLine: 'underline' },
});
