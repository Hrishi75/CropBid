// =============================================================================
// DoorSpotField: "I'm at this address now, save the exact spot"
// =============================================================================
// Under the address at checkout and in the address book. What it saves and why
// is in lib/doorSpot. Three things it is careful about:
//
//   ALWAYS OPTIONAL, AND SAYS SO. Somebody ordering for their parents is not at
//   the address, and their own position would send the bag to the wrong door.
//   THE ADDRESS COMES FIRST, because a spot belongs to one address: change the
//   words and it stops counting, which is said rather than done quietly.
//   IT CAN BE CHECKED. "See it on the map" shows the very spot that will be
//   driven to, so a wrong one is caught by the person who knows.
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { PressScale } from './motion';
import { IconCheck, IconPin } from './icons';
import { findDoor, mapUrl, spotFor, type DoorSpot, type SpotAnswer } from '../lib/doorSpot';
import { colors, design, font } from '../theme';

export function DoorSpotField({ city, at, spot, keptAs, onChange, onLooking }: {
  city: string;
  /** doorKey of the address as it is typed now, '' while it is not whole. */
  at: string;
  spot: DoorSpot | null;
  /** The saved address it is kept with, for next time. Absent when there is none. */
  keptAs?: string;
  onChange: (spot: DoorSpot | null) => void;
  /** So that whatever would send the address waits for the answer. */
  onLooking?: (looking: boolean) => void;
}) {
  const { t } = useTranslation();
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<SpotAnswer | 'no address' | null>(null);
  const left = useRef<AbortController | null>(null);
  useEffect(() => () => { left.current?.abort(); }, []);

  const here = spotFor(spot, at);

  async function press() {
    if (looking) return;
    if (at === '') { setProblem('no address'); return; }
    const mine = new AbortController();
    left.current = mine;
    setProblem(null);
    setLooking(true);
    onLooking?.(true);
    const got = await findDoor(city, mine.signal);
    if (mine.signal.aborted) return;
    setLooking(false);
    onLooking?.(false);
    // For the address as it was when they pressed, which is what they meant.
    if (got.kind === 'found') onChange({ ...got.spot, metres: got.metres, at });
    else setProblem(got);
  }

  if (here) {
    return (
      <View style={styles.saved}>
        <View style={styles.row}>
          <IconCheck size={14} sw={2.6} stroke={colors.forest} />
          <Text style={styles.savedTitle}>{t('Exact spot saved')}</Text>
        </View>
        <Text style={styles.savedBody}>
          {here.metres
            ? t('Your phone was sure to about {{n}} metres. We will come to this spot, and call if we cannot find the door.', { n: here.metres })
            : t('We will come to this spot, and call if we cannot find the door.')}
          {keptAs ? ` ${t('Kept with "{{label}}" in your saved addresses, so you do this only once.', { label: keptAs })}` : ''}
        </Text>
        <View style={styles.links}>
          <PressScale onPress={() => { void Linking.openURL(mapUrl(here)); }} scaleTo={0.96}>
            <Text style={styles.link}>{t('See it on the map')}</Text>
          </PressScale>
          <PressScale onPress={() => onChange(null)} scaleTo={0.96}>
            <Text style={[styles.link, styles.remove]}>{t('Remove it')}</Text>
          </PressScale>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <PressScale onPress={press} scaleTo={0.98} cardStyle={styles.button}>
        {looking
          ? <ActivityIndicator size="small" color={colors.forest} />
          : <IconPin size={17} stroke={colors.forest} />}
        <Text style={styles.buttonText}>
          {looking ? t('Finding the exact spot…') : t("I'm at this address now, save the exact spot")}
        </Text>
      </PressScale>

      {problem ? (
        <View style={styles.problem}>
          <Text style={styles.problemText}>
            {problem === 'no address' ? t('Write the address and PIN code first, then press this.')
              : problem.kind === 'refused' ? t('Location is not allowed for CropBid. That is fine: we will use the address you wrote.')
              : problem.kind === 'rough' ? t('Your phone shares only a rough location with CropBid, which could be a street away. Choose Precise, or skip this.')
              : problem.kind === 'far' ? t('You are not in {{city}} right now. Save the spot when you are at the address, or skip this.', { city })
              : t('Your phone could not find the exact spot. Step outside or near a window and press again, or skip this.')}
          </Text>
          {problem !== 'no address' && (problem.kind === 'refused' || problem.kind === 'rough') && problem.settings ? (
            <PressScale onPress={() => { void Linking.openSettings(); }} scaleTo={0.96}>
              <Text style={styles.link}>{t('Open settings')}</Text>
            </PressScale>
          ) : null}
        </View>
      ) : spot && at !== '' && !looking ? (
        <View style={styles.problem}>
          <Text style={styles.problemText}>{t('You changed the address, so its exact spot is left out. Press again if you are there now.')}</Text>
        </View>
      ) : null}

      <Text style={styles.note}>
        {t('Optional. It takes us to your door without calling you. Only CropBid sees it, never the shop. Skip it if you are ordering for someone else.')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 12 },
  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    borderWidth: 1.5, borderColor: colors.forest, borderRadius: 12,
    paddingVertical: 12, paddingHorizontal: 12,
  },
  buttonText: { flexShrink: 1, fontFamily: font.sansSemi, fontSize: 14, lineHeight: 19, color: colors.forest, textAlign: 'center' },
  note: { fontFamily: font.sans, fontSize: 12, lineHeight: 17, color: design.ink3, marginTop: 7 },
  problem: { backgroundColor: 'rgba(200,96,43,0.08)', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, marginTop: 8 },
  problemText: { fontFamily: font.sansMed, fontSize: 13, lineHeight: 18, color: colors.ember },
  saved: { marginTop: 12, backgroundColor: design.mint, borderRadius: 12, padding: 12, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  savedTitle: { fontFamily: font.sansSemi, fontSize: 14.5, color: colors.forest },
  savedBody: { fontFamily: font.sans, fontSize: 12.5, lineHeight: 18, color: design.ink2 },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 },
  link: { fontFamily: font.sansSemi, fontSize: 13.5, color: colors.forest, textDecorationLine: 'underline', marginTop: 4 },
  remove: { color: colors.ember },
});
