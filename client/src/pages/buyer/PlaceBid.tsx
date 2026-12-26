// =============================================================================
// PlaceBid — Bid on a specific listing
// =============================================================================
// Loads the listing by :id and renders the BidForm alongside a summary of the
// lot. Redirects back if the listing isn't found.
//
// The summary used to end in a price line drawn from the lot's id, with a note
// promising AI "win likelihood" to come. Neither was real, so both are gone.
// =============================================================================

import { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { BidForm } from '../../components/bids/BidForm';
import { ContractProposal } from '../../components/contracts/ContractProposal';
import { useAuth } from '../../context/AuthContext';
import { Skeleton } from '../../components/ui/Skeleton';
import { formatCurrency } from '../../utils/currency';
import { listingImage } from '../../utils/cropImages';
import api from '../../lib/axios';
import toast from 'react-hot-toast';
import type { Listing } from '../../types';

export function PlaceBid() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get(`/listings/${id}`)
      .then(({ data }) => setListing(data))
      .catch(() => {
        toast.error('Listing not found');
        navigate(-1);
      })
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) {
    return (
      <DashboardLayout>
        <Skeleton height={32} width={240} />
        <div style={{ marginTop: 16 }}><Skeleton height={400} /></div>
      </DashboardLayout>
    );
  }

  if (!listing) return null;

  const priceMid = (listing.pricePerUnitMin + listing.pricePerUnitMax) / 2;

  return (
    <DashboardLayout>
      <div className="cb-page-eyebrow">
        Marketplace / <Link to={`/listings/${listing.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>Lot #{listing.id.slice(-6).toUpperCase()}</Link> / Bid
      </div>
      <h1 className="cb-page-title" style={{ marginTop: 12 }}>
        Make your<br />
        <span className="cb-italic">opening bid.</span>
      </h1>

      <div className="cb-split" style={{ gap: 24, marginTop: 28 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <BidForm listing={listing} />
          {/* An FMCG buyer can also propose a supply contract; not on a local
              shop's lot, which sells by the kilo. The server holds both rules. */}
          {user?.buyerProfile?.companyType === 'FMCG' && listing.farmer?.sellerType !== 'LOCAL_SHOP' && (
            <ContractProposal listing={listing} />
          )}
        </div>

        <aside style={{ position: 'sticky', top: 76, alignSelf: 'flex-start', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="cb-card">
            <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
              <div style={{ width: 56, height: 56, borderRadius: 8, background: 'var(--cb-paper-2)', overflow: 'hidden', flexShrink: 0 }}>
                {listingImage(listing) ? (
                  <img src={listingImage(listing)!} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26 }}>🌾</div>
                )}
              </div>
              <div>
                <div style={{ fontWeight: 500 }}>{listing.cropName}</div>
                {listing.cropVariety && <div className="cb-tiny" style={{ marginTop: 2 }}>{listing.cropVariety}</div>}
                <div className="cb-tiny" style={{ marginTop: 4 }}>Grade {listing.qualityGrade}{listing.organic && ' · Organic'}</div>
              </div>
            </div>
            <div className="cb-tiny" style={{ borderTop: '1px solid var(--cb-line)', paddingTop: 10 }}>
              {listing.quantity} {listing.unit.toLowerCase()} · {listing.location}, {listing.state}
            </div>
            {listing.farmer?.user && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--cb-line)' }}>
                <div className="cb-eyebrow" style={{ marginBottom: 6 }}>Seller</div>
                <div style={{ fontWeight: 500, fontSize: 14 }}>{listing.farmer.user.name}</div>
                <div className="cb-tiny" style={{ marginTop: 2 }}>Trust {Math.round(listing.farmer.user.trustScore || 0)}</div>
              </div>
            )}
          </div>

          <div className="cb-card">
            <div className="cb-eyebrow" style={{ marginBottom: 10 }}>Lot reference</div>
            <div className="cb-small">
              Listing mid-range <span className="cb-mono" style={{ color: 'var(--cb-ink)' }}>{formatCurrency(priceMid, listing.currency)}/{listing.unit.toLowerCase()}</span>
            </div>
          </div>
        </aside>
      </div>
    </DashboardLayout>
  );
}
