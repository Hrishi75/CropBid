// =============================================================================
// GovNotice — whose information this is, and that we are not the government
// =============================================================================
// Google Play bars an app from claiming a link to government it does not have.
// The rates and forecast are computed from government data and the schemes
// screen is about government schemes, so all three say where the information
// comes from, with a link to it, and that CropBid is a private service. The
// store listing says the same (docs/play-store-launch.md); keep both.
// =============================================================================

import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, design, font } from '../theme';

const RATES_SOURCES = [
  { label: 'agmarknet.gov.in', url: 'https://agmarknet.gov.in' },
  { label: 'data.gov.in', url: 'https://data.gov.in' },
];
const SCHEMES_SOURCES = [{ label: 'myscheme.gov.in', url: 'https://www.myscheme.gov.in' }];

export function GovNotice({ about }: { about: 'rates' | 'schemes' }) {
  const { t } = useTranslation();
  const sources = about === 'rates' ? RATES_SOURCES : SCHEMES_SOURCES;
  return (
    <View style={styles.box}>
      <Text style={styles.text}>
        {t('CropBid is a private service. It is not a government app and is not affiliated with or endorsed by any government body.')}{' '}
        {about === 'rates'
          ? t('Mandi prices come from the Government of India’s AGMARKNET data:')
          : t('Each scheme below opens its own official site. You can also check any scheme at:')}{' '}
        {sources.map((s, i) => (
          <Text key={s.url}>
            {i > 0 ? ', ' : ''}
            <Text
              style={styles.link}
              accessibilityRole="link"
              onPress={() => { void Linking.openURL(s.url).catch(() => {}); }}
            >
              {s.label}
            </Text>
          </Text>
        ))}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginHorizontal: 16, marginTop: 14, marginBottom: 12, padding: 12,
    backgroundColor: design.paper, borderWidth: 1, borderColor: design.line, borderRadius: 12,
  },
  text: { fontFamily: font.sans, fontSize: 12, lineHeight: 17, color: design.ink2 },
  link: { fontFamily: font.sansSemi, color: colors.forest, textDecorationLine: 'underline' },
});
