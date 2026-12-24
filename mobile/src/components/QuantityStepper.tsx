// =============================================================================
// QuantityStepper — how much of a listing a shopper wants
// =============================================================================
// Listings are denominated in the unit the FARMER sells in (kg, quintal or
// tonne), and the direct-purchase API takes its quantity in that same unit. A
// shopper buying "1" of a quintal-denominated lot would be ordering 100 kg, so
// nothing here counts in listing units where a household pack exists: a packed
// lot moves by one PACK and converts on the way out, and the pill reads the
// weight in the basket ("1.5 kg"), because "3 500 g" reads as three and a half
// kilos. Only a bulk-only crop with no pack (cotton, maize) is stepped by its own
// unit, and then the step size is scaled per unit rather than being a flat 1.
//
// THE PACK IS THE STEP, NOT WHAT THE AMOUNT IS COUNTED IN. The sizes on offer are
// not multiples of it: paneer comes in 200 g and 500 g. Counted in whole packs,
// 500 g read as "600 g" while the bill charged for 500.
//
// Floating point is the real hazard here: 0.1 + 0.2 is 0.30000000000000004, and
// that number would go on to be multiplied by a price and sent as an order
// quantity. Pack arithmetic is therefore rounded in KILOGRAMS — where every
// pack is a whole number of grams — and only then converted, which is what
// keeps a 500 g pack off a TONNE lot from collapsing to zero.
// =============================================================================

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CartPack } from '../context/CartContext';
import type { Unit } from '../api/types';
import { weightLabel } from '../lib/catalog';
import { unitLabel } from '../lib/format';
import { colors, design, font } from '../theme';

// Roughly a half-kilo of resolution in every denomination, so the buttons move
// by an amount a household actually thinks in. Only reached by pack-less lots.
const STEP: Record<Unit, number> = { KG: 0.5, QUINTAL: 0.05, TONNE: 0.005 };

// Quantities are floats, so a comparison with stock allows for the dust.
const DUST = 1e-9;

/** A stored quantity in kilograms, to the gram. */
function inKg(pack: CartPack, quantity: number): number {
  return Number((quantity * (pack.kg / pack.units)).toFixed(3));
}

/** One pack more or less, in the LISTING's own unit. Never below one pack. */
function movePack(pack: CartPack, quantity: number, delta: number): number {
  const kg = Math.max(pack.kg, inKg(pack, quantity) + delta * pack.kg);
  return Number(kg.toFixed(3)) / (pack.kg / pack.units);
}

/** What one tap of + or − moves, in listing units. */
export function stepFor(pack: CartPack | null, unit: Unit): number {
  return pack ? pack.units : STEP[unit] ?? 1;
}

interface Props {
  /** The current amount, in the listing's own unit. */
  value: number;
  /** Called with the next amount, in the listing's own unit. */
  onChange: (next: number) => void;
  unit: Unit;
  /** The household pack this lot is shelved as, if it has one. */
  pack: CartPack | null;
  /** Stock ceiling, in listing units. */
  max: number;
  /**
   * 'sm' is the pill that sits on a shelf card or beside a cart row's price.
   * 'md' is the wider control the listing screen gives a whole line to.
   */
  size?: 'sm' | 'md';
  /** Lets the smallest step remove the row instead of clamping at one step. */
  onEmpty?: () => void;
}

export function QuantityStepper({
  value, onChange, unit, pack, max, size = 'md', onEmpty,
}: Props) {
  const step = stepFor(pack, unit);
  // What one step is, and what is in the basket.
  const label = pack ? pack.label : unitLabel(unit);
  const total = pack ? weightLabel(inKg(pack, value), pack.liquid) : `${value} ${label}`;

  // Never offer a quantity the server would reject: the floor is one step and
  // the ceiling is whatever stock is actually left.
  const atMin = value <= step + DUST;
  const atMax = value + step > max + DUST;

  const move = (delta: number) => {
    if (delta < 0 && atMin) { onEmpty?.(); return; }
    const next = pack
      ? movePack(pack, value, delta)
      : Math.round(Math.max(step, value + delta * step) * 1000) / 1000;
    onChange(Math.min(next, Math.max(max, step)));
  };

  const small = size === 'sm';

  return (
    <View style={[styles.wrap, small ? styles.wrapSm : styles.wrapMd]}>
      <Pressable
        onPress={() => move(-1)}
        disabled={atMin && !onEmpty}
        hitSlop={6}
        accessibilityLabel={atMin && onEmpty ? `Remove ${label}` : `Less ${label}`}
        style={[styles.btn, small ? styles.btnSm : styles.btnMd, atMin && !onEmpty && styles.btnOff]}
      >
        <Text style={[styles.btnText, small && styles.btnTextSm]}>{atMin && onEmpty ? '🗑' : '−'}</Text>
      </Pressable>

      <View style={styles.valueWrap} accessible accessibilityLabel={total}>
        <Text style={[styles.value, small && styles.valueSm]} numberOfLines={1}>{total}</Text>
      </View>

      <Pressable
        onPress={() => move(1)}
        disabled={atMax}
        hitSlop={6}
        accessibilityLabel={`More ${label}`}
        style={[styles.btn, small ? styles.btnSm : styles.btnMd, atMax && styles.btnOff]}
      >
        <Text style={[styles.btnText, small && styles.btnTextSm]}>+</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.3,
    borderColor: colors.forest,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  wrapSm: { borderRadius: 9 },
  wrapMd: { borderRadius: 12 },
  btn: { backgroundColor: design.mint, alignItems: 'center', justifyContent: 'center' },
  btnSm: { paddingHorizontal: 9, paddingVertical: 5 },
  btnMd: { paddingHorizontal: 14, paddingVertical: 10 },
  btnOff: { opacity: 0.4 },
  btnText: { fontFamily: font.sansBold, fontSize: 16, lineHeight: 19, color: colors.forest },
  btnTextSm: { fontSize: 14, lineHeight: 17 },
  valueWrap: { minWidth: 44, paddingHorizontal: 6, alignItems: 'center' },
  value: { fontFamily: font.sansBold, fontSize: 15, color: design.ink },
  valueSm: { fontSize: 13 },
});
