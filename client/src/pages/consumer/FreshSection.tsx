// =============================================================================
// FreshSection: order by midnight, at the door by morning
// =============================================================================
// CropBid's own list: vegetables, fruit and dairy it buys at the mandi that
// night and delivers in the morning, at prices CropBid sets (CLAUDE.md §3e).
// The same section as the app's Fresh tab (mobile/src/components/FreshLane).
//
// THE CUTOFF IS A REAL ONE. Everything paid for during a day is bought together
// before dawn, so an order after midnight joins the next day's round. That is
// what the clock counts to, and it names the arrival DAY, because "tomorrow
// morning" at 11pm on a Sunday is ambiguous exactly when it matters.
//
// NOTHING HERE SAYS WE CHECK THE GOODS, and an item carries no grade: a grade
// is a seller's word for its own lot, and nothing measures one.
// =============================================================================

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCart } from '../../context/CartContext';
import type { FreshInfo, Listing } from '../../types';
import { formatExact } from '../../utils/currency';
import { cropImageFor } from '../../utils/cropImages';
import { cropNames, freshPacks, soldBy } from '../../utils/fresh';
import { deliveryMorning, formatDeliveryDay, remaining } from '../../utils/freshWindow';
import { QuantityStepper } from './QuantityStepper';

const SECTIONS: { id: FreshInfo['category']; title: string }[] = [
  { id: 'veg', title: 'Vegetables' },
  { id: 'fruits', title: 'Fruits' },
  { id: 'dairy', title: 'Milk & Dairy' },
];

/** What a card does when a size is pressed by someone with no basket. Null when they cannot order. */
export type OnGuestPick = ((listing: Listing, kg: number) => void) | null;

export function FreshClock() {
  const { t, i18n } = useTranslation();
  const [now, setNow] = useState(() => new Date());

  // Reads the clock on every tick rather than counting down, so a tab left in
  // the background comes back to the right time. At midnight it rolls on to the
  // next day by itself: there is always a next round to order into.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const { hh, mm, ss } = remaining(now);

  return (
    <div className="fr-clock">
      <div className="fr-clock-day">
        {t('At your door {{day}}, in the morning', { day: formatDeliveryDay(deliveryMorning(now), i18n.language) })}
      </div>
      <div className="fr-clock-row" role="timer">
        {[[hh, t('HRS')], [mm, t('MIN')], [ss, t('SEC')]].map(([value, label], i) => (
          <span key={i} className="fr-digit">
            <b>{value}</b>
            <small>{label}</small>
          </span>
        ))}
        <span className="fr-clock-left">{t('left to order')}<br /><strong>{t('before 12 am')}</strong></span>
      </div>
    </div>
  );
}

export function FreshCard({ listing, onGuestPick }: { listing: Listing; onGuestPick: OnGuestPick }) {
  const { t, i18n } = useTranslation();
  const { quantityOf, add, setQuantity, remove } = useCart();
  const fresh = listing.fresh!;
  const { name, also } = cropNames(listing, i18n.language);
  const image = listing.images[0] || cropImageFor(listing.cropName);
  const inCart = quantityOf(listing.id);

  return (
    <div className="st-card fr-card">
      <div className="fr-pic">
        {image ? <img src={image} alt="" loading="lazy" /> : <span aria-hidden="true">{fresh.emoji}</span>}
      </div>
      <div className="st-card-body">
        <div className="st-name">{name}</div>
        {also && <div className="st-meta">{also}</div>}
        <div className="st-qty">
          {formatExact(listing.retailPricePerUnit!, listing.currency)}/{t(soldBy(fresh))}
        </div>
        <div className="fr-buy">
          {inCart > 0 ? (
            <QuantityStepper
              value={inCart}
              onChange={(q) => setQuantity(listing.id, q)}
              max={listing.remainingQuantity}
              step={fresh.packsKg[0]}
              liquid={fresh.liquid}
              size="sm"
              onEmpty={() => remove(listing.id)}
            />
          ) : (
            freshPacks(listing).map((pack) => (
              <button
                key={pack.kg}
                type="button"
                className="fr-size"
                aria-label={`${t('Add')} ${name}, ${pack.label}, ${formatExact(pack.price, listing.currency)}`}
                onClick={() => (onGuestPick ? onGuestPick(listing, pack.kg) : add(listing, pack.kg))}
              >
                <span>{pack.label}</span>
                <b>{formatExact(pack.price, listing.currency)}</b>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function FreshList({ listings, onGuestPick }: { listings: Listing[]; onGuestPick: OnGuestPick }) {
  const { t } = useTranslation();
  const [only, setOnly] = useState<FreshInfo['category'] | null>(null);
  const sections = SECTIONS
    .map((s) => ({ ...s, rows: listings.filter((l) => l.fresh?.category === s.id) }))
    .filter((s) => s.rows.length > 0);
  // A category that has sold out since it was picked shows everything again,
  // not an empty page.
  const shown = sections.some((s) => s.id === only) ? sections.filter((s) => s.id === only) : sections;

  return (
    <div className="cn-lane-stack" style={{ gap: 26 }}>
      {sections.length > 1 && (
        <div className="fr-chips">
          <button type="button" className={`cb-pill ${shown === sections ? 'active' : ''}`} onClick={() => setOnly(null)}>
            {t('All')}
          </button>
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`cb-pill ${shown !== sections && only === s.id ? 'active' : ''}`}
              onClick={() => setOnly(s.id)}
            >
              {t(s.title)}
            </button>
          ))}
        </div>
      )}
      {shown.map((s) => (
        <div key={s.id} className="cn-lane-group">
          <h3 className="cn-lane-title">{t(s.title)}</h3>
          <div className="cn-grid">
            {s.rows.map((l) => <FreshCard key={l.id} listing={l} onGuestPick={onGuestPick} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
