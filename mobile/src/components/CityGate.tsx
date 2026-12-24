// =============================================================================
// CityGate: the first question a household is asked, "do you deliver to me?"
// =============================================================================
// Shown before any produce, because an order that cannot be delivered is worse
// than an empty shop. The phone's location answers it in one tap; the cities
// are listed under it for anyone who says no, or is ordering for another town.
//
// ANDROID'S OWN QUESTION COMES AFTER THE TAP, never on opening the app. A
// permission asked for out of nowhere is refused, and after two refusals
// Android stops asking.
//
// OUTSIDE IS NOT A DEAD END. Mandi rates and selling work all over India, so
// somebody we cannot deliver to is told that, and can still pick a city to
// order for someone who lives there.
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { Mono } from './buyerKit';
import { PressScale } from './motion';
import { IconChevR, IconPin } from './icons';
import { whereAmI, type Whereabouts } from '../lib/deliveryArea';
import { retailCities } from '../api/endpoints';
import type { RetailCity } from '../api/types';
import { colors, design, font } from '../theme';

export function CityGate({
  cities, failed, loaded, current, dropped, saving, onPick, onRetry, onKeep, onRates, onPartner,
}: {
  cities: RetailCity[];
  failed: boolean;
  loaded: boolean;
  /** The city they shop in now, or ''. */
  current: string;
  /** Their saved city is one CropBid no longer delivers to. */
  dropped: boolean;
  saving: string;
  onPick: (city: string) => void;
  onRetry: () => void;
  /** Back to the shelf without changing. Absent when there is none to go back to. */
  onKeep?: () => void;
  onRates: () => void;
  onPartner: () => void;
}) {
  const { t } = useTranslation();
  const [looking, setLooking] = useState(false);
  const [answer, setAnswer] = useState<Whereabouts | null>(null);
  // A city tapped while the phone is still looking wins over a late answer.
  const asked = useRef(0);
  useEffect(() => () => { asked.current++; }, []);

  const names = cities.map((c) => c.city).join(' & ');

  async function locate() {
    const mine = ++asked.current;
    setAnswer(null);
    setLooking(true);
    const got = await whereAmI(cities, retailCities().catch(() => cities));
    if (mine !== asked.current) return;
    setLooking(false);
    setAnswer(got);
  }

  function pick(city: string) {
    asked.current++;
    setLooking(false);
    onPick(city);
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <View style={styles.icon}>
          <IconPin size={22} stroke={colors.forest} />
        </View>
        <Mono style={styles.eyebrow}>{t('DELIVERY')}</Mono>
        <Text style={styles.title}>{t('Do we deliver to you?')}</Text>
        {dropped ? (
          <Text style={styles.warn}>
            {t("We don't deliver to homes in {{city}} at the moment. Pick a city we serve to see what can reach you.", { city: current })}
          </Text>
        ) : null}

        {failed ? (
          <View>
            <Text style={styles.note}>{t('Could not load the cities we deliver to.')}</Text>
            <PressScale onPress={onRetry} scaleTo={0.96}>
              <Text style={styles.link}>{t('Try again')}</Text>
            </PressScale>
          </View>
        ) : !loaded ? (
          <ActivityIndicator color={colors.forest} style={{ marginTop: 14 }} />
        ) : cities.length === 0 ? (
          <Text style={styles.note}>{t('We are not delivering to homes anywhere right now.')}</Text>
        ) : (
          <>
            <Text style={styles.body}>
              {t('CropBid delivers to homes in {{cities}} for now.', { cities: names })}
            </Text>

            {answer?.kind === 'inside' ? (
              <View style={styles.outside}>
                <Text style={styles.outsideTitle}>{t('Yes, we deliver to you')}</Text>
                <Text style={styles.outsideBody}>
                  {answer.pin
                    ? t('You are near PIN code {{pin}}, in {{city}}.', { pin: answer.pin, city: answer.city })
                    : t('You are in {{city}}.', { city: answer.city })}
                </Text>
                <PressScale onPress={() => pick(answer.city)} scaleTo={0.98} cardStyle={styles.locate}>
                  <Text style={styles.locateText}>
                    {saving === answer.city ? t('Saving…') : t('Shop in {{city}}', { city: answer.city })}
                  </Text>
                </PressScale>
              </View>
            ) : answer?.kind === 'outside' ? (
              <View style={styles.outside}>
                <Text style={styles.outsideTitle}>
                  {answer.pin
                    ? t("We don't deliver to {{pin}} yet", { pin: answer.pin })
                    : t('We are not where you are yet')}
                </Text>
                {answer.pin ? (
                  <Text style={styles.outsideBody}>
                    {t('That is the PIN code your phone says you are near. If yours is different, pick your city below.')}
                  </Text>
                ) : null}
                <Text style={styles.outsideBody}>
                  {t('You can still order for someone in {{cities}}: pick their city below. Mandi rates and selling your crop work all over India.', { cities: names })}
                </Text>
                <View style={styles.outsideLinks}>
                  <PressScale onPress={onRates} scaleTo={0.96}><Text style={styles.link}>{t('See mandi rates')}</Text></PressScale>
                  <PressScale onPress={onPartner} scaleTo={0.96}><Text style={styles.link}>{t('Sell or buy in bulk')}</Text></PressScale>
                </View>
              </View>
            ) : (
              <>
                <PressScale onPress={looking ? undefined : locate} scaleTo={0.98} cardStyle={styles.locate}>
                  {looking
                    ? <ActivityIndicator size="small" color={colors.surface} />
                    : <IconPin size={16} stroke={colors.surface} />}
                  <Text style={styles.locateText}>{looking ? t('Checking where you are…') : t('Use my location')}</Text>
                </PressScale>
                <Text style={styles.note}>
                  {t('Your phone finds your PIN code, with help from Google. CropBid saves only the city.')}
                </Text>
              </>
            )}

            {answer?.kind === 'refused' ? (
              <View style={styles.warnBox}>
                <Text style={styles.warnText}>{t('Location is not allowed for CropBid. That is fine: pick your city below.')}</Text>
                {answer.settings ? (
                  <PressScale onPress={() => { void Linking.openSettings(); }} scaleTo={0.96}>
                    <Text style={styles.link}>{t('Open settings')}</Text>
                  </PressScale>
                ) : null}
              </View>
            ) : answer?.kind === 'unknown' ? (
              <Text style={styles.warn}>{t('Your phone could not tell where you are. Check that location is on, or pick your city below.')}</Text>
            ) : null}

            <Text style={styles.or}>{answer?.kind === 'outside' ? t('Ordering for someone there?') : t('Or pick your city')}</Text>
            <View style={styles.list}>
              {cities.map((c) => {
                const on = current.toLowerCase() === c.city.toLowerCase();
                return (
                  <PressScale
                    key={`${c.city}-${c.state}`}
                    onPress={() => pick(c.city)}
                    scaleTo={0.98}
                    cardStyle={[styles.row, on && styles.rowOn]}
                  >
                    <View style={[styles.rowIcon, on && styles.rowIconOn]}>
                      <IconPin size={16} stroke={on ? colors.surface : colors.forest} />
                    </View>
                    <View style={styles.grow}>
                      <Text style={[styles.rowName, on && styles.rowNameOn]}>
                        {saving === c.city ? t('Saving…') : c.city}
                      </Text>
                      <Mono style={[styles.rowState, on && styles.rowStateOn]}>
                        {on ? `${c.state.toUpperCase()} · ${t('CURRENT')}` : c.state.toUpperCase()}
                      </Mono>
                    </View>
                    <IconChevR size={12} stroke={on ? colors.surface : design.ink3} />
                  </PressScale>
                );
              })}
            </View>
          </>
        )}
      </View>
      {onKeep ? (
        <PressScale onPress={onKeep} scaleTo={0.94} style={styles.keepWrap}>
          <Text style={styles.keep}>{t('Keep {{city}}', { city: current })}</Text>
        </PressScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  wrap: { paddingHorizontal: 16, paddingTop: 18 },
  card: {
    backgroundColor: design.paper,
    borderWidth: 1, borderColor: design.line, borderRadius: 20,
    padding: 18, gap: 8,
  },
  icon: {
    width: 44, height: 44, borderRadius: 22, marginBottom: 6,
    alignItems: 'center', justifyContent: 'center', backgroundColor: design.mint,
  },
  eyebrow: { fontSize: 10, letterSpacing: 1, color: design.ink3 },
  title: { fontFamily: font.sansSemi, fontSize: 22, letterSpacing: -0.3, color: design.ink },
  body: { fontFamily: font.sans, fontSize: 14, lineHeight: 20, color: design.ink2 },
  note: { fontFamily: font.sans, fontSize: 12.5, lineHeight: 18, color: design.ink3 },
  link: { fontFamily: font.sansSemi, fontSize: 14, color: colors.forest, textDecorationLine: 'underline', marginTop: 6 },
  locate: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: colors.forest, borderRadius: 14, paddingVertical: 14, marginTop: 6,
  },
  locateText: { fontFamily: font.sansSemi, fontSize: 15, color: colors.surface },
  outside: { backgroundColor: design.mint, borderRadius: 14, padding: 14, gap: 4, marginTop: 4 },
  outsideTitle: { fontFamily: font.sansSemi, fontSize: 16, color: design.ink },
  outsideBody: { fontFamily: font.sans, fontSize: 13.5, lineHeight: 19, color: design.ink2 },
  outsideLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 },
  warn: {
    fontFamily: font.sansMed, fontSize: 13.5, lineHeight: 19, color: colors.ember,
    backgroundColor: 'rgba(200,96,43,0.08)', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9,
  },
  warnBox: { backgroundColor: 'rgba(200,96,43,0.08)', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9 },
  warnText: { fontFamily: font.sansMed, fontSize: 13.5, lineHeight: 19, color: colors.ember },
  or: { fontFamily: font.sansMed, fontSize: 13, color: design.ink2, marginTop: 10 },
  list: { gap: 8, marginTop: 2 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: design.bg,
    borderWidth: 1, borderColor: design.line, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 12,
  },
  rowOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  rowIcon: {
    width: 34, height: 34, borderRadius: 17,
    alignItems: 'center', justifyContent: 'center', backgroundColor: design.mint,
  },
  rowIconOn: { backgroundColor: 'rgba(244,241,234,0.14)' },
  rowName: { fontFamily: font.sansSemi, fontSize: 16, color: design.ink },
  rowNameOn: { color: colors.surface },
  rowState: { fontSize: 9.5, letterSpacing: 0.7, color: design.ink3, marginTop: 2 },
  rowStateOn: { color: colors.sage2 },
  keepWrap: { alignSelf: 'center', marginTop: 14, paddingVertical: 6, paddingHorizontal: 12 },
  keep: { fontFamily: font.sansSemi, fontSize: 13, color: design.ink3 },
});
