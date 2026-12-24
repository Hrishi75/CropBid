// =============================================================================
// FreshLane: order by midnight, at the door by morning
// =============================================================================
// CropBid's own list first: vegetables, fruit and dairy it buys at the mandi
// that night and delivers in the morning, at prices CropBid sets. Under it, any
// farm selling direct in the same city, which arrives on the same round but is
// the farm's own lot at the farm's own price, so it has its own heading.
//
// One column with the sizes on each row, so a week's basket is filled without
// opening a page per item. The clock that governs all of it sits above
// (components/FreshBanner).
// =============================================================================

import React from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Mono } from './buyerKit';
import { DeliveryList, type DeliveryRow, type DeliveryRowCart } from './DeliveryList';
import { packVariants, railFor, type PackVariant, type RailId } from '../lib/catalog';
import { freshPacks, matchesSearch } from '../lib/fresh';
import type { Listing } from '../api/types';
import { design, font, spacing } from '../theme';

const SECTIONS = [
  { id: 'veg', title: 'Vegetables' },
  { id: 'fruits', title: 'Fruits' },
  { id: 'dairy', title: 'Milk & Dairy' },
] as const;

/** What a farm's lot is sold to a household in. Empty when it has no household pack. */
function farmPacks(l: Listing): PackVariant[] {
  if (!l.directSaleEnabled || l.retailPricePerUnit == null) return [];
  return packVariants({
    crop: l.cropName,
    cat: railFor(l.cropName),
    unit: l.unit,
    floor: l.retailPricePerUnit,
    ceiling: l.retailPricePerUnit,
    retail: l.retailPricePerUnit,
    stockUnits: l.remainingQuantity,
  });
}

const rowsOf = (listings: Listing[], packs: (l: Listing) => PackVariant[]): DeliveryRow[] =>
  listings.map((listing) => ({ listing, variants: packs(listing) })).filter((r) => r.variants.length > 0);

/** The categories with something in them, for the chips above the list. */
export function laneCategories(fresh: Listing[], farms: Listing[]): Set<RailId> {
  return new Set([
    ...fresh.map((l) => l.fresh!.category),
    ...rowsOf(farms, farmPacks).map((r) => railFor(r.listing.cropName)),
  ]);
}

export function FreshLane({
  fresh, farms, loaded, query, category, cart, onOpen, onGuestPick,
}: {
  /** CropBid's own items. */
  fresh: Listing[];
  /** Farm lots open for direct sale in the same city. */
  farms: Listing[];
  loaded: boolean;
  /** Lower-cased and trimmed. */
  query: string;
  category: RailId | null;
  cart: ((listing: Listing) => DeliveryRowCart) | null;
  onOpen: (listing: Listing) => void;
  onGuestPick?: (listing: Listing, variant: PackVariant) => void;
}) {
  const { t } = useTranslation();
  if (!loaded) return null;

  const found = (l: Listing) => query === '' || matchesSearch(l, query);
  const sections = SECTIONS
    .filter((s) => category === null || s.id === category)
    .map((s) => ({ ...s, rows: rowsOf(fresh.filter((l) => l.fresh?.category === s.id && found(l)), freshPacks) }))
    .filter((s) => s.rows.length > 0);
  const farmRows = rowsOf(
    farms.filter((l) => (category === null || railFor(l.cropName) === category) && found(l)),
    farmPacks,
  );
  const shared = { cart, onOpen, onGuestPick };

  if (sections.length === 0 && farmRows.length === 0) {
    const searching = query !== '' || category !== null;
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyEmoji}>🧺</Text>
        <Text style={styles.emptyTitle}>
          {searching ? t('Nothing matches. Try another name.') : t('Nothing on the list right now')}
        </Text>
        {searching ? null : (
          <Text style={styles.emptyBody}>{t('Pull down to check again.')}</Text>
        )}
      </View>
    );
  }

  return (
    <>
      {sections.map((s) => (
        <View key={s.id}>
          <Head title={t(s.title)} count={s.rows.length} />
          <DeliveryList rows={s.rows} {...shared} />
        </View>
      ))}
      {farmRows.length > 0 ? (
        <View>
          <Head title={t('Straight from farms near you')} count={farmRows.length} />
          <DeliveryList rows={farmRows} {...shared} />
        </View>
      ) : null}
    </>
  );
}

function Head({ title, count }: { title: string; count: number }) {
  const { t } = useTranslation();
  return (
    <View style={styles.head}>
      <Text style={styles.title}>{title}</Text>
      <Mono style={styles.count}>{count} {count === 1 ? t('ITEM') : t('ITEMS')}</Mono>
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    paddingHorizontal: spacing.lg, marginTop: 22, marginBottom: 10,
  },
  title: { flexShrink: 1, fontFamily: font.sansSemi, fontSize: 18, letterSpacing: -0.35, color: design.ink },
  count: { fontSize: 10, letterSpacing: 1, color: design.ink3 },
  empty: { alignItems: 'center', paddingHorizontal: 24, paddingVertical: 40, gap: 8 },
  emptyEmoji: { fontSize: 34 },
  emptyTitle: { fontFamily: font.sansSemi, fontSize: 16, color: design.ink, textAlign: 'center' },
  emptyBody: { fontFamily: font.sans, fontSize: 13.5, lineHeight: 19, color: design.ink3, textAlign: 'center' },
});
