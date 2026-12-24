// =============================================================================
// Bid Service — Business Logic for Manual Bidding
// =============================================================================
// BIDDING RULES:
//   1. Bid price must be >= listing's minBidPrice (floor price)
//   2. A buyer can only have ONE active bid per listing
//   3. Can't bid on your own listing (no self-dealing)
//   4. Can't bid on SOLD or EXPIRED listings
//   5. Accepting a bid doesn't auto-create a transaction yet (Phase 11)
//   6. Counter-offers set a new price the buyer can accept or revise
//
// BID LIFECYCLE:
//   PENDING → ACCEPTED (farmer accepts) → Transaction created (Phase 11)
//   PENDING → REJECTED (farmer declines)
//   PENDING → COUNTERED (farmer proposes different price)
//   COUNTERED → PENDING (buyer revises their bid)
//   PENDING → EXPIRED (time ran out, if expiresAt was set)
// =============================================================================

import { assertNoContactDetails } from '../utils/contactDetails';
import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { notifyNewBid, notifyBidAccepted, notifyBidRejected, notifyBidCountered } from './notification.helpers';
import { createTransaction } from './transaction.service';
import { claimLotQuantity, rejectBidsOverStock, STOCK_EPSILON } from './lotStock';
import type { FreightPayer } from '../utils/freight';
import { alertNewOrder } from './orderAlert.service';
import { PUBLIC_BUYER_USER_SELECT, redactBidContact, redactBidContacts } from './contactVisibility';

// --- Input types ---
interface PlaceBidInput {
  listingId: string;
  bidPricePerUnit: number;
  quantity: number;
  message?: string;
  deliveryAddress?: string;
  contactPhone?: string;
  paymentTerms?: string;
  deliveryTerms?: string;
  freightPaidBy?: FreightPayer;
}

// Counterparty-safe farmer shape: public display fields only — never the
// private profile (bankDetails, apmcLicense, fpoName, farmSizeAcres).
// Mirrors PUBLIC_FARMER_SELECT in listing/browse services, plus userId,
// which involvement checks compare against (it equals the public user.id).
const PUBLIC_FARMER_SELECT = {
  id: true,
  userId: true,
  state: true,
  country: true,
  organicCertified: true,
  certificationBody: true,
  verified: true,
  user: { select: { id: true, name: true, trustScore: true, avatar: true } },
} as const;

// The seller needs to know where to send the goods and whom to call. When the
// order form didn't collect these (one-tap consumer buy, agent bids, buyer
// requirement fills), snapshot the buyer's profile phone/location instead of
// leaving the seller blind. Exported for requirement.service, which builds the
// same order snapshot from a requirement's delivery address.
export async function orderContactDefaults(
  buyerId: string,
  input: { deliveryAddress?: string; contactPhone?: string },
) {
  // Whitespace-only values count as "not supplied" — otherwise they'd both
  // skip the profile fallback and render as blank order details.
  const deliveryAddress = input.deliveryAddress?.trim();
  const contactPhone = input.contactPhone?.trim();
  if (deliveryAddress && contactPhone) {
    return { deliveryAddress, contactPhone };
  }
  const buyer = await prisma.user.findUnique({
    where: { id: buyerId },
    select: { phone: true, location: true },
  });
  return {
    deliveryAddress: deliveryAddress || buyer?.location || null,
    contactPhone: contactPhone || buyer?.phone || null,
  };
}

// =============================================================================
// Who may bid on the market
// =============================================================================
// A restaurant negotiates, it does not buy off the shelf: it posts what its
// kitchen needs and haggles with the sellers who answer (requirement offers,
// with counters). So a RESTAURANT buyer may browse lots and their prices but
// not bid on one, here or in a live auction. Read from the buyer profile at
// the moment of bidding, so a changed company type takes effect at once.
export const RESTAURANT_NO_BIDS =
  'Restaurants buy by posting what the kitchen needs and negotiating with sellers. Post a request for this crop instead.';

export async function bidsOnMarket(userId: string): Promise<boolean> {
  const profile = await prisma.buyerProfile.findUnique({ where: { userId }, select: { companyType: true } });
  return profile?.companyType !== 'RESTAURANT';
}

// =============================================================================
// PLACE BID — Buyer submits a bid on a listing
// =============================================================================
export async function placeBid(buyerId: string, input: PlaceBidInput) {
  // CropBid is the point of contact: no phone, email or chat link in text the
  // other side reads (utils/contactDetails.ts).
  assertNoContactDetails(input.message);
  // Get the listing with farmer info
  const listing = await prisma.listing.findUnique({
    where: { id: input.listingId },
    include: { farmer: true },
  });

  if (!listing) {
    throw new ApiError(404, 'Listing not found');
  }

  // Rule: Can't bid on non-active listings
  if (listing.status !== 'ACTIVE') {
    throw new ApiError(400, `Cannot bid on a ${listing.status.toLowerCase()} listing`);
  }

  // Rule: CropBid's own Fresh items are for homes, at a fixed price
  if (listing.freshKey) throw new ApiError(400, 'This is sold to homes at a fixed price and does not take bids');

  // Rule: Can't bid on your own listing
  if (listing.farmer.userId === buyerId) {
    throw new ApiError(400, 'You cannot bid on your own listing');
  }

  if (!(await bidsOnMarket(buyerId))) throw new ApiError(403, RESTAURANT_NO_BIDS, 'RESTAURANT_NO_BIDS');

  // Rule: Bid price must meet the floor price
  if (input.bidPricePerUnit < listing.pricePerUnitMin) {
    throw new ApiError(400, `Bid must be at least ${listing.pricePerUnitMin} per ${listing.unit} (floor price)`);
  }

  // Rule: Quantity can't exceed available
  // Validate against remainingQuantity, not the original quantity: direct-sale
  // consumer purchases decrement remainingQuantity, so this is the real stock a
  // bulk bid can still claim (and equals quantity for listings with no direct sales).
  if (input.quantity > listing.remainingQuantity + STOCK_EPSILON) {
    throw new ApiError(400, `Only ${listing.remainingQuantity} ${listing.unit} available`);
  }

  // Rule: One active bid per buyer per listing
  const existingBid = await prisma.bid.findFirst({
    where: {
      listingId: input.listingId,
      buyerId,
      status: { in: ['PENDING', 'COUNTERED'] },
    },
  });

  if (existingBid) {
    throw new ApiError(400, 'You already have an active bid on this listing. Update or withdraw it first.');
  }

  // Calculate total
  const totalAmount = input.bidPricePerUnit * input.quantity;

  const contact = await orderContactDefaults(buyerId, input);

  const bid = await prisma.bid.create({
    data: {
      listingId: input.listingId,
      buyerId,
      bidPricePerUnit: input.bidPricePerUnit,
      quantity: input.quantity,
      totalAmount,
      currency: listing.currency,
      message: input.message || null,
      deliveryAddress: contact.deliveryAddress,
      contactPhone: contact.contactPhone,
      paymentTerms: input.paymentTerms || null,
      deliveryTerms: input.deliveryTerms || null,
      // Always written, never left to mean "whatever the listing says at
      // accept": a seller editing the listing must not change a pending bid.
      freightPaidBy: input.freightPaidBy ?? listing.freightPaidBy,
      isAgentBid: false,
      status: 'PENDING',
    },
    include: {
      listing: {
        include: {
          farmer: { select: PUBLIC_FARMER_SELECT },
        },
      },
      buyer: { select: { id: true, name: true, trustScore: true, avatar: true } },
    },
  });

  // Notify the farmer
  notifyNewBid(
    listing.farmer.userId, bid.buyer!.name, listing.cropName,
    input.bidPricePerUnit, listing.currency, listing.unit,
    listing.id, bid.id
  ).catch(() => {}); // Fire and forget

  return bid;
}

// =============================================================================
// GET BIDS FOR LISTING — Farmer sees all bids on their listing
// =============================================================================
export async function getBidsForListing(listingId: string, farmerId: string) {
  // Verify the farmer owns this listing
  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    include: { farmer: true },
  });

  if (!listing) throw new ApiError(404, 'Listing not found');
  if (listing.farmer.userId !== farmerId) {
    throw new ApiError(403, 'You can only view bids on your own listings');
  }

  const bids = await prisma.bid.findMany({
    where: { listingId },
    orderBy: { createdAt: 'desc' },
    include: {
      // Identity only. The buyer's phone and the snapshotted order contact are
      // withheld until the deal is paid — see contactVisibility.ts.
      buyer: { select: PUBLIC_BUYER_USER_SELECT },
      transaction: { select: { paymentStatus: true } },
    },
  });

  return redactBidContacts(bids);
}

// =============================================================================
// GET MY BIDS — Buyer sees all their bids across listings
// =============================================================================
export async function getMyBids(buyerId: string, status?: string) {
  const where: any = { buyerId };
  if (status) where.status = status;

  const bids = await prisma.bid.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: {
      listing: {
        include: {
          farmer: { select: PUBLIC_FARMER_SELECT },
        },
      },
    },
  });

  return bids;
}

// =============================================================================
// GET ALL INCOMING BIDS — Farmer sees all bids across all their listings
// =============================================================================
export async function getIncomingBids(farmerId: string, status?: string) {
  const farmerProfile = await prisma.farmerProfile.findUnique({
    where: { userId: farmerId },
  });

  if (!farmerProfile) throw new ApiError(400, 'Farmer profile not found');

  const where: any = {
    listing: { farmerId: farmerProfile.id },
  };
  if (status) where.status = status;

  const bids = await prisma.bid.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: {
      listing: true,
      // Identity only — same gate as getBidsForListing above.
      buyer: { select: PUBLIC_BUYER_USER_SELECT },
      transaction: { select: { paymentStatus: true } },
    },
  });

  return redactBidContacts(bids);
}

// =============================================================================
// ACCEPT BID — Farmer accepts a buyer's bid
// =============================================================================
export async function acceptBid(
  bidId: string,
  farmerId: string,
  // What the seller was shown. A bid revised since then is refused (409).
  expected: { freightPaidBy?: FreightPayer; bidPricePerUnit?: number } = {},
) {
  const bid = await prisma.bid.findUnique({
    where: { id: bidId },
    include: {
      listing: { include: { farmer: true } },
    },
  });

  if (!bid) throw new ApiError(404, 'Bid not found');
  if (bid.listing.farmer.userId !== farmerId) {
    throw new ApiError(403, 'You can only accept bids on your own listings');
  }
  if (bid.status !== 'PENDING') {
    throw new ApiError(400, `Cannot accept a ${bid.status.toLowerCase()} bid`);
  }
  if (
    (expected.freightPaidBy !== undefined && expected.freightPaidBy !== bid.freightPaidBy) ||
    (expected.bidPricePerUnit !== undefined && expected.bidPricePerUnit !== bid.bidPricePerUnit)
  ) {
    throw new ApiError(409, 'The buyer has changed this bid. Check the new price and delivery terms, then accept again.', 'BID_CHANGED');
  }

  // Accept this bid and reject all other pending bids on the same listing.
  // The listing claim is a CONDITIONAL updateMany (status must still be sellable),
  // not an unconditional update. This closes a TOCTOU double-sell: two concurrent
  // acceptBid calls for different bids on the same listing would both pass the
  // status pre-check above, then both write ACCEPTED. With the conditional claim,
  // the second transaction blocks on the row lock, re-evaluates against the now
  // committed SOLD row, gets count 0, and bails — so only one bid can win.
  //
  // The claim also requires remainingQuantity >= bid.quantity so a bid can't be
  // accepted for more stock than is actually left after direct-sale consumer
  // purchases and earlier accepts. Accepting sells the bid's quantity only:
  // the rest stays on sale, and the lot is SOLD once nothing is left
  // (lotStock.ts).
  //
  // ACTIVE only, never IN_AUCTION. A lot in a live auction is the auction's to
  // sell: accepting an older pending bid here used to sell it, and then the
  // auction sold it again to its winner when it ended. The pre-check below
  // gives the seller a reason; the claim is what makes it hold.
  if (bid.listing.status === 'IN_AUCTION') {
    throw new ApiError(409, 'This lot is in a live auction. Wait for the auction to end.', 'LOT_IN_AUCTION');
  }
  const accepted = await prisma.$transaction(async (tx) => {
    const remaining = await claimLotQuantity(tx, bid.listingId, bid.quantity);
    if (remaining === null) {
      throw new ApiError(409, 'This listing is no longer available — its stock was reduced or another sale just went through.');
    }

    // Conditional on the price and delivery terms as read, so a buyer revising
    // the bid while this runs makes the accept miss instead of accepting terms
    // the check above never saw.
    const claimedBid = await tx.bid.updateMany({
      where: {
        id: bidId,
        status: 'PENDING',
        bidPricePerUnit: bid.bidPricePerUnit,
        freightPaidBy: bid.freightPaidBy,
      },
      data: { status: 'ACCEPTED' },
    });
    if (claimedBid.count === 0) {
      throw new ApiError(409, 'This bid changed or is no longer pending. Refresh and check it again.', 'BID_CHANGED');
    }

    // Turn down only the bids what is left cannot fill; the rest stay open.
    await rejectBidsOverStock(tx, bid.listingId, bidId, remaining);

    // Create the escrow transaction in the SAME tx so an accepted sale always
    // has a payable record — atomic, never fire-and-forget.
    await createTransaction(bidId, tx);

    return tx.bid.findUniqueOrThrow({
      where: { id: bidId },
      include: {
        listing: true,
        buyer: { select: { id: true, name: true, trustScore: true, avatar: true } },
        // So the seller's screen can open the deal it just made.
        transaction: { select: { id: true } },
      },
    });
  });

  // Notify buyer (best-effort: the sale is already committed above). It
  // carries the deal, so the bell opens the page that says what happens next.
  notifyBidAccepted(
    bid.buyerId, bid.listing.cropName, bid.bidPricePerUnit,
    bid.currency, bid.listing.unit, bid.listingId, bidId,
    { transactionId: accepted.transaction?.id, freightPaidBy: bid.freightPaidBy },
  ).catch(() => {});
  void alertNewOrder(bidId, 'BID_ACCEPTED');

  // The seller gets names only: the bid's snapshotted phone and address stay
  // with CropBid (contactVisibility.ts).
  return redactBidContact(accepted);
}

// =============================================================================
// REJECT BID — Farmer declines a bid
// =============================================================================
export async function rejectBid(bidId: string, farmerId: string) {
  const bid = await prisma.bid.findUnique({
    where: { id: bidId },
    include: { listing: { include: { farmer: true } } },
  });

  if (!bid) throw new ApiError(404, 'Bid not found');
  if (bid.listing.farmer.userId !== farmerId) {
    throw new ApiError(403, 'You can only reject bids on your own listings');
  }
  if (bid.status !== 'PENDING' && bid.status !== 'COUNTERED') {
    throw new ApiError(400, `Cannot reject a ${bid.status.toLowerCase()} bid`);
  }

  const rejected = await prisma.bid.update({
    where: { id: bidId },
    data: { status: 'REJECTED' },
    include: {
      buyer: { select: { id: true, name: true } },
    },
  });

  notifyBidRejected(bid.buyerId, bid.listing.cropName, bid.listingId, bidId).catch(() => {});

  return redactBidContact(rejected);
}

// =============================================================================
// COUNTER BID — Farmer proposes a different price
// =============================================================================
export async function counterBid(bidId: string, farmerId: string, counterPrice: number) {
  const bid = await prisma.bid.findUnique({
    where: { id: bidId },
    include: { listing: { include: { farmer: true } } },
  });

  if (!bid) throw new ApiError(404, 'Bid not found');
  if (bid.listing.farmer.userId !== farmerId) {
    throw new ApiError(403, 'You can only counter bids on your own listings');
  }
  if (bid.status !== 'PENDING') {
    throw new ApiError(400, `Cannot counter a ${bid.status.toLowerCase()} bid`);
  }

  if (counterPrice < bid.listing.pricePerUnitMin) {
    throw new ApiError(400, `Counter price cannot be below your floor price (${bid.listing.pricePerUnitMin})`);
  }

  const countered = await prisma.bid.update({
    where: { id: bidId },
    data: {
      status: 'COUNTERED',
      counterPrice,
    },
    include: {
      buyer: { select: { id: true, name: true, trustScore: true, avatar: true } },
      listing: true,
    },
  });

  notifyBidCountered(
    bid.buyerId, bid.listing.cropName, counterPrice,
    bid.listing.currency, bid.listing.unit, bid.listingId, bidId
  ).catch(() => {});

  return redactBidContact(countered);
}

// =============================================================================
// UPDATE BID — Buyer updates their bid (e.g., after a counter-offer)
// =============================================================================
export async function updateBid(bidId: string, buyerId: string, newPrice: number, freightPaidBy?: FreightPayer) {
  const bid = await prisma.bid.findUnique({
    where: { id: bidId },
    include: { listing: true },
  });

  if (!bid) throw new ApiError(404, 'Bid not found');
  if (bid.buyerId !== buyerId) {
    throw new ApiError(403, 'You can only update your own bids');
  }
  if (bid.status !== 'COUNTERED' && bid.status !== 'PENDING') {
    throw new ApiError(400, `Cannot update a ${bid.status.toLowerCase()} bid`);
  }

  if (newPrice < bid.listing.pricePerUnitMin) {
    throw new ApiError(400, `Bid must be at least ${bid.listing.pricePerUnitMin} (floor price)`);
  }

  // Conditional on the bid still being open. An accept committing between the
  // read above and this write would otherwise be undone: the bid back to
  // PENDING with new terms, while the deal keeps the terms it was accepted on.
  const claimed = await prisma.bid.updateMany({
    where: { id: bidId, status: { in: ['PENDING', 'COUNTERED'] } },
    data: {
      bidPricePerUnit: newPrice,
      totalAmount: newPrice * bid.quantity,
      ...(freightPaidBy && { freightPaidBy }),
      status: 'PENDING', // Reset to pending after buyer revises
      counterPrice: null, // Clear the counter
    },
  });
  if (claimed.count === 0) {
    throw new ApiError(409, 'The seller has just answered this bid. Refresh to see where it stands.', 'BID_CHANGED');
  }

  return prisma.bid.findUniqueOrThrow({
    where: { id: bidId },
    include: {
      listing: true,
      buyer: { select: { id: true, name: true, trustScore: true, avatar: true } },
    },
  });
}

// =============================================================================
// WITHDRAW BID — Buyer cancels their own bid
// =============================================================================
export async function withdrawBid(bidId: string, buyerId: string) {
  const bid = await prisma.bid.findUnique({ where: { id: bidId } });

  if (!bid) throw new ApiError(404, 'Bid not found');
  if (bid.buyerId !== buyerId) {
    throw new ApiError(403, 'You can only withdraw your own bids');
  }
  if (bid.status === 'ACCEPTED') {
    throw new ApiError(400, 'Cannot withdraw an accepted bid');
  }

  await prisma.bid.delete({ where: { id: bidId } });

  return { message: 'Bid withdrawn successfully' };
}
