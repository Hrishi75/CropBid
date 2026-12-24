// =============================================================================
// DeliveryList — everything arriving tomorrow morning, in every size we sell it
// =============================================================================
// The rails above answer "what is the going rate for tomatoes". This answers a
// different question: "what can I actually get delivered, and how much of it".
// A household filling a week's basket wants the whole list in one column with
// the sizes on it, not five horizontal scrollers to swipe through.
//
// MULTIPLE SKUs PER ROW. One pack size is enough for a card in a rail; it is
// not enough here. Somebody who wants 5 kg of onions should tap "5 kg", not
// "1 kg" and then +1 four times. CropBid's own Fresh items carry their sizes
// (lib/fresh); a farm's come off a fixed ladder anchored to the crop's own base
// pack (lib/catalog `packVariants`), so a staple never starts at 100 g.
//
// THE SIZE CHIP IS THE BUY BUTTON. Tapping "2 kg" puts 2 kg in the basket, and
// the row then shows a stepper for that line instead. Selecting a size and then
// hunting for a separate ADD is two taps where one will do, and the chip
// already says exactly what it will do.
//
// EVERY ROW IS ON SALE. Nothing here is a catalogue entry nobody is selling:
// the list is what the server returned, so an item with no price is not on it.
// =============================================================================

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Mono } from './buyerKit';
import { PressScale } from './motion';
import { QuantityStepper } from './QuantityStepper';
import { IconLeaf } from './icons';
import { type PackVariant } from '../lib/catalog';
import { cropNames, soldBy } from '../lib/fresh';
import { exactMoney } from '../lib/format';
import { listingImage } from '../utils/cropImages';
import type { Listing } from '../api/types';
import { colors, design, font, radius, spacing } from '../theme';

export interface DeliveryRowCart {
  /** How much of this listing is already in the basket, in listing units. */
  inCart: number;
  /**
   * Quantity is in the LISTING's own unit, and that is the whole conversion.
   * The basket derives the pack itself (CartContext `packOf`), so tapping
   * "2 kg" on a kilo-based lot stores 2 units against a 1 kg pack and the
   * stepper reads "2 × 1 kg". Passing a pack in here as well would be a second
   * source for something the cart already knows.
   */
  add: (listing: Listing, quantity: number) => void;
  setQuantity: (listingId: string, quantity: number) => void;
  remove: (listingId: string) => void;
}

/**
 * A lot and the sizes it is sold in.
 *
 * The variants are computed by the CALLER, not per row, so that whatever counts
 * the list ("12 items") is counting rows that will actually render. Working it
 * out in here instead let a bulk-only crop be counted in the heading and then
 * return null, and the header disagreed with the list underneath it.
 */
export interface DeliveryRow {
  listing: Listing;
  variants: PackVariant[];
}

export function DeliveryList({
  rows,
  cart,
  onOpen,
  onGuestPick,
}: {
  rows: DeliveryRow[];
  /** Null for anyone who is not a signed-in shopper: they read the list, they do not fill it. */
  cart: ((listing: Listing) => DeliveryRowCart) | null;
  /**
   * Opens a farm's lot. A Fresh item has no page to open: the row already says
   * everything there is to say about it.
   */
  onOpen: (listing: Listing) => void;
  /**
   * A signed-out visitor tapping a size. Given only for guests, who could
   * become shoppers, so the chip asks them to log in instead of doing nothing.
   * Left out for a signed-in farmer or buyer, whose account cannot fill a
   * basket at all, so their chips stay read-only.
   */
  onGuestPick?: (listing: Listing, variant: PackVariant) => void;
}) {
  if (rows.length === 0) return null;

  return (
    <View style={styles.wrap}>
      {rows.map(({ listing, variants }) => (
        <Row
          key={listing.id}
          listing={listing}
          variants={variants}
          cart={cart ? cart(listing) : null}
          onOpen={listing.fresh ? undefined : () => onOpen(listing)}
          onGuestPick={onGuestPick ? (v) => onGuestPick(listing, v) : undefined}
        />
      ))}
    </View>
  );
}

function Row({
  listing,
  variants,
  cart,
  onOpen,
  onGuestPick,
}: {
  listing: Listing;
  variants: PackVariant[];
  cart: DeliveryRowCart | null;
  onOpen?: () => void;
  onGuestPick?: (variant: PackVariant) => void;
}) {
  const { t, i18n } = useTranslation();
  const photo = listingImage(listing);
  const { fresh } = listing;
  const { name, also } = cropNames(listing, i18n.language);
  // A Fresh item is priced per kilo already; a farm's lot may be per quintal.
  const perKg = fresh ? listing.retailPricePerUnit! : variants[0].price / variants[0].kg;
  const inCart = cart?.inCart ?? 0;

  return (
    <View style={styles.row}>
      <PressScale onPress={onOpen} scaleTo={onOpen ? 0.99 : 1} style={styles.rowTopSlot} cardStyle={styles.rowTop}>
        {photo ? (
          <Image source={{ uri: photo }} style={styles.thumb} />
        ) : (
          <View style={[styles.thumb, styles.thumbFallback]}>
            {fresh
              ? <Text style={styles.thumbEmoji}>{fresh.emoji}</Text>
              : <Text style={styles.thumbLetter}>{listing.cropName.trim().charAt(0).toUpperCase()}</Text>}
          </View>
        )}

        <View style={styles.info}>
          <View style={styles.nameRow}>
            <Text style={styles.crop} numberOfLines={1}>{name}</Text>
            {listing.organic ? <IconLeaf size={13} stroke={colors.sage} /> : null}
          </View>
          {/* A farm's grade is what the farm says of its own lot. CropBid does
              not grade what it sells, so a Fresh item carries none. */}
          {fresh ? (
            also ? <Text style={styles.sub} numberOfLines={1}>{also}</Text> : null
          ) : (
            <Text style={styles.sub} numberOfLines={1}>
              {listing.cropVariety ?? listing.location} · Grade {listing.qualityGrade}
            </Text>
          )}
          <Text style={styles.perKg}>
            {exactMoney(perKg, listing.currency)}
            <Text style={styles.perKgUnit}>/{t(soldBy('KG', fresh))}</Text>
          </Text>
        </View>
      </PressScale>

      {/* The sizes. They are the buy control: a shopper's add to the basket,
          a guest's open the log-in card, and a trader's are read-only because
          their account has no basket to add to. */}
      {cart ? (
        inCart > 0 ? (
          <View style={styles.inBasket}>
            <Mono style={styles.inBasketLabel}>{t('IN YOUR BASKET')}</Mono>
            <QuantityStepper
              value={inCart}
              onChange={(q) => cart.setQuantity(listing.id, q)}
              unit={listing.unit}
              // Stepped by the crop's BASE pack, which is the first rung of
              // the ladder. A shopper who tapped 5 kg can then come down in
              // 1 kg steps rather than being locked to multiples of five.
              pack={{ label: variants[0].label, kg: variants[0].kg, units: variants[0].units, liquid: fresh?.liquid }}
              max={listing.remainingQuantity}
              size="sm"
              onEmpty={() => cart.remove(listing.id)}
            />
          </View>
        ) : (
          <View style={styles.skus}>
            {variants.map((v) => (
              <SkuChip
                key={v.label}
                variant={v}
                currency={listing.currency}
                onPress={() => cart.add(listing, v.units)}
              />
            ))}
          </View>
        )
      ) : onGuestPick ? (
        <View style={styles.skus}>
          {variants.map((v) => (
            <SkuChip
              key={v.label}
              variant={v}
              currency={listing.currency}
              onPress={() => onGuestPick(v)}
            />
          ))}
        </View>
      ) : (
        <View style={styles.skus}>
          {variants.map((v) => (
            <View key={v.label} style={[styles.chipSlot, styles.chip, styles.chipFlat]}>
              <Text style={styles.chipSize}>{v.label}</Text>
              <Text style={styles.chipPrice}>{exactMoney(v.price, listing.currency)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function SkuChip({
  variant,
  currency,
  onPress,
}: {
  variant: PackVariant;
  currency: string;
  onPress: () => void;
}) {
  return (
    <PressScale onPress={onPress} scaleTo={0.94} style={styles.chipSlot} cardStyle={styles.chip}>
      <Text style={styles.chipSize}>{variant.label}</Text>
      <Text style={styles.chipPrice}>{exactMoney(variant.price, currency)}</Text>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.lg },

  row: {
    backgroundColor: design.paper,
    borderWidth: 1,
    borderColor: design.line,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  rowTopSlot: { alignSelf: 'stretch' },
  rowTop: { flexDirection: 'row', gap: spacing.md, backgroundColor: 'transparent' },

  thumb: { width: 62, height: 62, borderRadius: radius.md, backgroundColor: design.paper2 },
  thumbFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: design.mint },
  thumbEmoji: { fontSize: 32 },
  thumbLetter: { fontFamily: font.sansBold, fontSize: 24, color: colors.sage },

  info: { flex: 1, justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  crop: { fontFamily: font.sansSemi, fontSize: 15.5, color: design.ink },
  sub: { fontFamily: font.sans, fontSize: 11.5, color: design.ink3, marginTop: 1 },
  perKg: { fontFamily: font.sansSemi, fontSize: 14, color: design.ink, marginTop: 4 },
  perKgUnit: { fontFamily: font.sans, fontSize: 11, color: design.ink3 },

  skus: { flexDirection: 'row', gap: 6, marginTop: spacing.md },
  // The flex lives on the Pressable (PressScale's `style`), because that is the
  // flex child of the row. Putting it on `cardStyle` styles the inner animated
  // view instead and the chips stay content-width.
  chipSlot: { flex: 1 },
  chip: {
    borderWidth: 1,
    borderColor: colors.forest,
    borderRadius: radius.md,
    paddingVertical: 7,
    alignItems: 'center',
    backgroundColor: design.paper,
  },
  // No border colour and no press target: the read-only version for a guest.
  chipFlat: { borderColor: design.line, opacity: 0.65 },
  chipSize: { fontFamily: font.sansSemi, fontSize: 12.5, color: design.ink },
  chipPrice: { fontFamily: font.sansMed, fontSize: 12, color: colors.forest, marginTop: 1 },

  inBasket: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: design.lineLight,
  },
  inBasketLabel: { fontSize: 9, letterSpacing: 0.8, color: colors.sage },
});
