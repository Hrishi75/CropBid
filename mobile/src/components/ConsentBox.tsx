// The sign-up tickbox: the age declaration and the agreement in one act, always
// starting unticked. The server records when it was ticked
// (server/src/utils/consent.ts), because under the DPDP Act proving consent is
// on us. Shared by the sign-up form and Continue with Google.

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing } from '../theme';

export const CONSENT_NEEDED =
  'Tick the box to confirm you are 18 or older and agree to the terms and privacy policy';

export function ConsentBox({ checked, onChange, onOpen }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Show one of the two documents. */
  onOpen: (kind: 'terms' | 'privacy') => void;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      onPress={() => onChange(!checked)}
      style={styles.row}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      hitSlop={4}
    >
      <View style={[styles.box, checked && styles.boxOn]}>
        {checked ? <Text style={styles.tick}>✓</Text> : null}
      </View>
      <View style={styles.words}>
        <Text style={styles.text}>{t('I am 18 or older and agree to the terms and privacy policy.')}</Text>
        <View style={styles.links}>
          <Text style={styles.link} onPress={() => onOpen('terms')}>{t('Read the terms')}</Text>
          <Text style={styles.link} onPress={() => onOpen('privacy')}>{t('Read the privacy policy')}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, marginBottom: spacing.lg },
  box: {
    width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, borderColor: colors.border,
    alignItems: 'center', justifyContent: 'center', marginTop: 1, backgroundColor: colors.surface,
  },
  boxOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  tick: { color: '#fff', fontSize: 13, fontWeight: '800', lineHeight: 15 },
  words: { flex: 1 },
  text: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg, marginTop: 4 },
  link: { fontSize: 13, lineHeight: 19, color: colors.ember, fontWeight: '600' },
});
