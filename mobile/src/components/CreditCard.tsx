// =============================================================================
// CreditCard — business credit, on a buyer's wallet: coming soon
// =============================================================================
// The app takes no applications (the user's call, 2026-12-01). An app that
// connects people with lenders has to declare itself a loan facilitator on
// Google Play, which asks for the lenders' papers, and no lender is signed.
// So this says it is coming and nothing more: no amounts, no repayment terms,
// no form, and no link to the website's form, which would be the same offer one
// tap away. The website and the server still take applications (CLAUDE.md §9).
//
// Opening it up here again means redoing the Play declarations first
// (docs/play-store-launch.md), so it is not a switch the server can flip.
// =============================================================================

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Mono } from './buyerKit';
import { colors, design, font, radius, spacing } from '../theme';

export function CreditCard() {
  const { t } = useTranslation();
  return (
    <View style={styles.card}>
      <Mono style={styles.kicker}>{t('BUSINESS CREDIT')}</Mono>
      <Text style={styles.title}>{t('Coming soon')}</Text>
      <Text style={styles.lede}>
        {t('We are still working on business credit. There is nothing to apply for in the app yet.')}
      </Text>
      <View style={styles.button} accessibilityRole="button" accessibilityState={{ disabled: true }}>
        <Text style={styles.buttonText}>{t('Launching soon')}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.lg, marginTop: spacing.xl,
    backgroundColor: design.paper, borderWidth: 1, borderColor: design.line,
    borderRadius: radius.lg, padding: spacing.lg,
  },
  kicker: { fontSize: 10, letterSpacing: 1.1, color: colors.sage, marginBottom: 6 },
  title: { fontFamily: font.sansBold, fontSize: 19, color: design.ink, letterSpacing: -0.3 },
  lede: { fontFamily: font.sans, fontSize: 13.5, lineHeight: 20, color: design.ink2, marginTop: 6 },
  button: {
    marginTop: spacing.lg, borderRadius: radius.md, paddingVertical: 14,
    alignItems: 'center', backgroundColor: design.paper2,
  },
  buttonText: { fontFamily: font.sansSemi, fontSize: 15, color: design.ink3 },
});
