// =============================================================================
// Admin Service — Platform Management & Overview
// =============================================================================
// Provides aggregated data for the admin dashboard plus management actions
// like viewing all users, suspending accounts, and overseeing transactions.
// =============================================================================

import { buyerPaysFreight } from '../utils/freight';
import { FEES_WHERE, GMV_WHERE, PLATFORM_FEE_PERCENT, buyerPaid } from './transaction.service';
import { countPaymentIssues, countSellersToPay } from './money.service';
import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { createNotification } from './notification.service';
import { sendPartnerStatusEmail } from './email.service';
import { recordAudit } from './audit.service';
import { hasPayoutDetails, openPayoutColumns } from './payoutDetails';
import { checkPasswordResetVolume, checkPayoutReadVolume } from './securityAlert.service';
import { generateTempPassword } from '../utils/tempPassword';
import bcrypt from 'bcryptjs';

// =============================================================================
// PLATFORM STATS — Top-level numbers for the dashboard
// =============================================================================
export async function getPlatformStats() {
  const [
    totalUsers,
    totalFarmers,
    totalBuyers,
    activeListings,
    totalListings,
    totalBids,
    totalTransactions,
    escrowTransactions,
    completedTransactions,
    totalNegotiations,
    gmv,
    platformRevenue,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { role: 'FARMER' } }),
    prisma.user.count({ where: { role: 'BUYER' } }),
    prisma.listing.count({ where: { status: 'ACTIVE' } }),
    prisma.listing.count(),
    prisma.bid.count(),
    prisma.transaction.count(),
    prisma.transaction.count({ where: { paymentStatus: 'ESCROW' } }),
    prisma.transaction.count({ where: { paymentStatus: 'RELEASED' } }),
    prisma.negotiation.count(),
    prisma.transaction.aggregate({ where: GMV_WHERE, _sum: { totalAmount: true } }),
    prisma.transaction.aggregate({ where: FEES_WHERE, _sum: { platformFeeAmount: true } }),
  ]);

  return {
    users: { total: totalUsers, farmers: totalFarmers, buyers: totalBuyers },
    listings: { total: totalListings, active: activeListings },
    bids: { total: totalBids },
    transactions: {
      total: totalTransactions,
      inEscrow: escrowTransactions,
      completed: completedTransactions,
    },
    negotiations: { total: totalNegotiations },
    financial: {
      gmv: gmv._sum.totalAmount || 0,
      platformRevenue: platformRevenue._sum.platformFeeAmount || 0,
    },
  };
}

// =============================================================================
// LIST USERS — Paginated user list with search
// =============================================================================
// Phone numbers are stored as typed: sign-up drops spaces, the profile editor
// keeps whatever it is given, so one person is `9822055667`, another
// `+919822055667` and a third `98220-55667` (CLAUDE.md §4). Both sides are
// therefore compared as digits only: the search with any leading 91 country
// code dropped, the stored number with its punctuation stripped in the query,
// matched as a substring so either form finds either.
//
// Only a search with no letters and no @ in it is a phone search, and only from
// four digits: "Ward 2026" is somebody's name, and its digits would otherwise
// match every account whose number contains 2026. Any other punctuation is let
// through, because the profile editor accepts any, so `98220.55667` is a real
// stored number an admin may paste back in. Letters in any script count, so a
// name typed in Devanagari is a name too.
export function phoneSearchDigits(search: string): string | null {
  if (/[\p{L}@]/u.test(search)) return null;
  let digits = search.replace(/\D/g, '');
  const typedCountryCode = /^\s*(\+91|91\D)/.test(search);
  if (typedCountryCode || (digits.length === 12 && digits.startsWith('91'))) {
    digits = digits.slice(2);
  }
  return digits.length >= 4 ? digits : null;
}

export async function getUsers(search?: string, role?: string, limit = 20, offset = 0) {
  const where: any = {};

  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { email: { contains: search, mode: 'insensitive' } },
    ];
    const phone = phoneSearchDigits(search);
    if (phone) {
      // Prisma cannot strip characters inside a where clause, so the ids come
      // from raw SQL. `phone` is digits only, so it holds no LIKE wildcards.
      const matches = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "User"
        WHERE regexp_replace(phone, '[^0-9]', '', 'g') LIKE '%' || ${phone} || '%'`;
      where.OR.push({ id: { in: matches.map((m) => m.id) } });
    }
  }

  // CONSUMER is most accounts: every sign-up is one until approved (§4).
  if (role && ['CONSUMER', 'FARMER', 'BUYER', 'ADMIN'].includes(role)) {
    where.role = role;
  }

  const [users, total, summary] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        location: true,
        country: true,
        trustScore: true,
        suspended: true,
        avatar: true,
        createdAt: true,
        ...DELETE_BLOCKER_SELECT,
      },
    }),
    prisma.user.count({ where }),
    getUserSummary(),
  ]);

  // Each row says whether it can be deleted and, if not, why, so the panel
  // shows the reason instead of a button that is refused. The counts it is
  // worked out from stay on the server.
  return {
    users: users.map(({ _count, wallet, ...u }) => ({
      ...u,
      deleteBlocker: userDeleteBlocker({ role: u.role, _count, wallet }),
    })),
    total,
    summary,
  };
}

// The headline counts on Admin -> Users, over every account, whatever the
// search or filter. They used to be counted from the twenty rows on screen,
// beside a growth figure and a "new this week" that were typed in.
export async function getUserSummary(now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const [roles, newLast7Days] = await Promise.all([
    prisma.user.groupBy({ by: ['role'], _count: { _all: true } }),
    prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
  ]);
  const byRole = { CONSUMER: 0, FARMER: 0, BUYER: 0, ADMIN: 0 };
  for (const r of roles) byRole[r.role] = r._count._all;
  return { byRole, newLast7Days };
}

// =============================================================================
// ONE USER — what support needs on screen when somebody rings
// =============================================================================
// The row in the list carries name, contact and trust score; this adds how
// they sign in, what they applied to be and where it stands, and how much they
// have done. It deliberately leaves out PAN, licence numbers and payout
// details: those are read in Admin -> Partners, and payout reads are audited
// there (§4a). Only a boolean says whether payout details are on file.
export async function getUserDetail(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      location: true,
      country: true,
      language: true,
      trustScore: true,
      suspended: true,
      createdAt: true,
      updatedAt: true,
      consentAt: true,
      consentVersion: true,
      mustChangePassword: true,
      password: true,
      googleId: true,
      farmerProfile: {
        select: {
          sellerType: true,
          businessName: true,
          shopType: true,
          state: true,
          status: true,
          statusNote: true,
          submittedAt: true,
          reviewedAt: true,
          organicCertified: true,
          cropsGrown: true,
          payoutUpiId: true,
          payoutAccountName: true,
          payoutAccountNumber: true,
          payoutIfsc: true,
          _count: { select: { listings: true } },
        },
      },
      buyerProfile: {
        select: {
          companyName: true,
          companyType: true,
          status: true,
          statusNote: true,
          submittedAt: true,
          reviewedAt: true,
        },
      },
      // Merged with DELETE_BLOCKER_SELECT by hand: spreading it would replace
      // these two keys whole.
      wallet: { select: { balance: true, ...DELETE_BLOCKER_SELECT.wallet.select } },
      _count: {
        select: {
          ...DELETE_BLOCKER_SELECT._count.select,
          bids: true,
          farmerTransactions: true,
          buyerTransactions: true,
          retailOrdersPlaced: true,
          retailOrdersTaken: true,
          buyerRequirements: true,
          requirementOffers: true,
          addresses: true,
        },
      },
    },
  });
  if (!user) throw new ApiError(404, 'User not found');

  const { password, googleId, farmerProfile, wallet, _count, ...rest } = user;

  let seller = null;
  if (farmerProfile) {
    const {
      payoutUpiId, payoutAccountName, payoutAccountNumber, payoutIfsc,
      _count: profileCount, ...profile
    } = farmerProfile;
    seller = {
      ...profile,
      listings: profileCount.listings,
      hasPayoutDetails: hasPayoutDetails({ payoutUpiId, payoutAccountName, payoutAccountNumber, payoutIfsc }),
    };
  }

  return {
    ...rest,
    hasPassword: password !== null,
    googleLinked: googleId !== null,
    seller,
    walletBalance: wallet?.balance ?? null,
    counts: {
      bids: _count.bids,
      dealsAsSeller: _count.farmerTransactions,
      dealsAsBuyer: _count.buyerTransactions,
      shopOrdersPlaced: _count.retailOrdersPlaced,
      shopOrdersTaken: _count.retailOrdersTaken,
      requests: _count.buyerRequirements,
      offers: _count.requirementOffers,
      addresses: _count.addresses,
    },
    deleteBlocker: userDeleteBlocker({ role: user.role, _count, wallet: user.wallet }),
  };
}

// =============================================================================
// LIST ALL LISTINGS — Admin view with filters
// =============================================================================
export async function getAllListings(status?: string, limit = 20, offset = 0) {
  const where: any = {};
  if (status) where.status = status;

  const [listings, total] = await Promise.all([
    prisma.listing.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      include: {
        // A select, never an include. An include returns every column on the
        // seller profile, which put PAN, Farmer ID, licence numbers and the
        // payout account on every row of this list, around the audited payout
        // read (getSellerPayoutDetails). The panel needs a name and a score.
        farmer: {
          select: {
            id: true,
            sellerType: true,
            businessName: true,
            user: { select: { id: true, name: true, trustScore: true, country: true } },
          },
        },
        // transactions: a lot that has sold is financial history and cannot
        // be deleted, and the panel needs to know before offering to.
        _count: { select: { bids: true, transactions: true } },
      },
    }),
    prisma.listing.count({ where }),
  ]);

  return { listings, total };
}

// =============================================================================
// LIST ALL TRANSACTIONS — Admin view
// =============================================================================
// The bid is included for its fulfilment snapshot — deliveryAddress,
// contactPhone, and the agreed terms. Without it an admin can see that an
// order exists but not where to ship it or who to call, which is most of the
// reason to look at this screen at all. Those fields live on Bid rather than
// Transaction because they're captured at order time (see schema.prisma).
export async function getAllTransactions(paymentStatus?: string, limit = 20, offset = 0) {
  const where: any = {};
  if (paymentStatus) where.paymentStatus = paymentStatus;

  const [transactions, total, summary] = await Promise.all([
    prisma.transaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      include: {
        listing: true,
        farmer: { select: { id: true, name: true, phone: true } },
        buyer: { select: { id: true, name: true, phone: true } },
        bid: {
          select: {
            quantity: true,
            deliveryAddress: true,
            contactPhone: true,
            paymentTerms: true,
            deliveryTerms: true,
            isDirectPurchase: true,
          },
        },
        // Whether freight is already booked. Ops arranges every delivery now,
        // so this row is the queue: no shipment means nobody has booked it yet.
        shipment: { select: { id: true, status: true } },
        // A household lot's shop order holds the delivery fee, which a refund
        // of that lot does not touch (§6). The fee is per order, so the row
        // needs the order's other lots too: it is owed back once, when every
        // lot in it is refunded, and only the order can say whether they are.
        retailOrder: { select: { id: true, deliveryFee: true, handlingFee: true, transactions: { select: { paymentStatus: true } } } },
      },
    }),
    prisma.transaction.count({ where }),
    getTransactionSummary(),
  ]);

  // What the buyer paid for this deal, which is what a refund owes them.
  // Refunds only change a column (§6), so whoever makes the bank transfer reads
  // the amount here: goods plus the buyer's share of delivery on a SPLIT or
  // BUYER deal (§2c). A shop order's own delivery fee is per order, not per
  // lot, and is sent separately as retailOrder.deliveryFee, with the handling
  // fee beside it (retailOrder.handlingFee), owed back on the same terms.
  return {
    transactions: transactions.map(({ retailOrder, ...t }) => ({
      ...t,
      buyerPaid: buyerPaid(t),
      retailOrder: retailOrder && {
        id: retailOrder.id,
        deliveryFee: retailOrder.deliveryFee,
        handlingFee: retailOrder.handlingFee,
        lots: retailOrder.transactions.length,
        refundedLots: retailOrder.transactions.filter((l) => l.paymentStatus === 'REFUNDED').length,
      },
    })),
    total,
    summary,
  };
}

// The headline counts on Admin -> Transactions, over every deal rather than
// the page on screen. There is no dispute record anywhere in the schema, so
// there is no dispute count: the tile that showed "0, no SLA breach" was a
// constant. The fee rate is the one createTransaction charges.
export async function getTransactionSummary() {
  const [statuses, fees] = await Promise.all([
    prisma.transaction.groupBy({ by: ['paymentStatus'], _count: { _all: true } }),
    prisma.transaction.aggregate({ where: FEES_WHERE, _sum: { platformFeeAmount: true } }),
  ]);
  const byStatus = { AWAITING_PAYMENT: 0, ESCROW: 0, RELEASED: 0, REFUNDED: 0, CANCELLED: 0 };
  for (const s of statuses) byStatus[s.paymentStatus] = s._count._all;
  return {
    byStatus,
    total: Object.values(byStatus).reduce((a, b) => a + b, 0),
    feesOnReleased: fees._sum.platformFeeAmount ?? 0,
    feePercent: PLATFORM_FEE_PERCENT,
  };
}

// =============================================================================
// LIST EQUIPMENT ENQUIRIES — Admin view of inbound machinery leads
// =============================================================================
// Enquiries are leads, not deals: they never become a Transaction, so they're
// invisible on every other admin screen. The dealer's phone is included
// because working a lead means calling both sides.
// The statuses a lead moves through, shared by both catalogues, and which
// catalogue a lead id belongs to: the two tables have separate id spaces.
const ENQUIRY_STATUSES = ['NEW', 'CONTACTED', 'CLOSED'];
export type EnquiryKind = 'EQUIPMENT' | 'AGRI_INPUT';

export async function getEquipmentEnquiries(status?: string, limit = 20, offset = 0) {
  const where: any = {};
  if (status && ENQUIRY_STATUSES.includes(status)) {
    where.status = status;
  }

  const [enquiries, total] = await Promise.all([
    prisma.equipmentEnquiry.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      include: {
        equipment: {
          select: {
            id: true,
            title: true,
            category: true,
            dealer: { select: { name: true, contactPhone: true, state: true } },
          },
        },
        user: { select: { id: true, name: true, phone: true, email: true, location: true } },
      },
    }),
    prisma.equipmentEnquiry.count({ where }),
  ]);

  return { enquiries, total };
}

// =============================================================================
// LIST INPUT ENQUIRIES — Admin view of seed, fertiliser and crop-protection leads
// =============================================================================
// These were invisible to everybody but the farmer who raised them: the only
// read path was getMyEnquiries, scoped to that farmer. So a lead /inputs
// produced could not be followed up, counted, or used to tell whether that
// marketplace works at all. Same shape as the equipment list above, so one
// page serves both.
//
// NOT FILTERED BY SELLABLE, on purpose. That gate decides what a farmer may
// browse and enquire about (CLAUDE.md section 10). A lead already raised is a
// fact about the past, and an admin needs to see it even if the shop's
// licence has since lapsed, which is exactly when somebody should be calling.
//
// The supplier's phone is included for the reason the dealer's is above:
// working a lead means calling both sides. Licence NUMBERS are not: they
// never leave the server, and nobody needs one to follow up a lead.
export async function getAgriInputEnquiries(status?: string, limit = 20, offset = 0) {
  const where: any = {};
  if (status && ENQUIRY_STATUSES.includes(status)) {
    where.status = status;
  }

  const [enquiries, total] = await Promise.all([
    prisma.agriInputEnquiry.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
      include: {
        agriInput: {
          select: {
            id: true,
            title: true,
            category: true,
            packSize: true,
            pricePerPack: true,
            subsidised: true,
            supplier: { select: { name: true, contactPhone: true, location: true, state: true } },
          },
        },
        user: { select: { id: true, name: true, phone: true, email: true, location: true } },
      },
    }),
    prisma.agriInputEnquiry.count({ where }),
  ]);

  return { enquiries, total };
}

// =============================================================================
// UPDATE ENQUIRY STATUS — Move a lead through the triage queue
// =============================================================================
// One function for both catalogues, told which by `kind`, the way the partner
// review takes SELLER or BUYER. The two tables have separate id spaces, so the
// kind is what makes an id mean one row rather than possibly two.
export async function updateEnquiryStatus(enquiryId: string, status: string, kind: EnquiryKind = 'EQUIPMENT') {
  if (!ENQUIRY_STATUSES.includes(status)) {
    throw new ApiError(400, 'Status must be NEW, CONTACTED, or CLOSED');
  }

  if (kind === 'AGRI_INPUT') {
    const enquiry = await prisma.agriInputEnquiry.findUnique({ where: { id: enquiryId } });
    if (!enquiry) throw new ApiError(404, 'Enquiry not found');
    return prisma.agriInputEnquiry.update({
      where: { id: enquiryId },
      data: { status: status as any },
      select: { id: true, status: true },
    });
  }

  const enquiry = await prisma.equipmentEnquiry.findUnique({ where: { id: enquiryId } });
  if (!enquiry) throw new ApiError(404, 'Enquiry not found');

  return prisma.equipmentEnquiry.update({
    where: { id: enquiryId },
    data: { status: status as any },
    select: { id: true, status: true },
  });
}

// =============================================================================
// UPDATE USER — Admin can modify user details (trust score, verification)
// =============================================================================
export async function updateUser(userId: string, data: { trustScore?: number; suspended?: boolean }) {
  const updateData: any = {};

  if (typeof data.trustScore === 'number') {
    updateData.trustScore = Math.max(0, Math.min(100, data.trustScore));
  }

  if (typeof data.suspended === 'boolean') {
    if (data.suspended) {
      // Guard at the server boundary, not just in the UI: an admin must never be
      // suspendable, or a crafted request could lock every admin out of the
      // platform. The role check is what makes the hidden UI button meaningful.
      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (!target) {
        throw new ApiError(404, 'User not found');
      }
      if (target.role === 'ADMIN') {
        throw new ApiError(403, 'Admin accounts cannot be suspended');
      }
      updateData.suspended = true;
      // Suspending revokes the refresh token so any live session can't be renewed
      // and dies once the short-lived access token expires.
      updateData.refreshToken = null;
    } else {
      // Reinstating leaves the token null — the user simply logs in again.
      updateData.suspended = false;
    }
  }

  return prisma.user.update({
    where: { id: userId },
    data: updateData,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      trustScore: true,
      suspended: true,
    },
  });
}

// =============================================================================
// DELETE LISTING — Admin removes a listing from the market
// =============================================================================
// Bids and negotiations hanging off the listing cascade with it. Listings that
// already produced a transaction are financial history and can't be deleted —
// those are only removed by purgeDemoData.
export async function deleteListing(listingId: string) {
  const listing = await prisma.listing.findUnique({
    where: { id: listingId },
    include: { _count: { select: { transactions: true } } },
  });
  if (!listing) throw new ApiError(404, 'Listing not found');
  if (listing._count.transactions > 0) {
    throw new ApiError(409, 'Listing has transactions attached and cannot be deleted');
  }

  await prisma.listing.delete({ where: { id: listingId } });
  return { id: listingId, cropName: listing.cropName };
}

// =============================================================================
// DELETE USER — Admin removes an account that never transacted
// =============================================================================
// Profiles, listings, bids, notifications, and agent config cascade with the
// user row. Negotiations that reference the user's agent config sit on OTHER
// users' bids, so they're cleared first to free the agent config's restrict
// FKs. Users with transactions are financial history — refuse.
//
// So is a wallet that has ever moved. The wallet and its entries cascade with
// the user, and a top-up is money CropBid took from them: deleting the row
// would leave the money in our account and no record of whose it is.

// What decides whether an account can go. The user list sends the answer on
// every row and deleteUser applies it, from this one function, so the panel
// can never offer a delete the server then refuses.
// A proposed or running supply contract blocks it too: the contract cascades
// with either party, so deleting one would silently end the other side's
// agreement before its first batch was ever a deal.
const LIVE_CONTRACT = { where: { status: { in: ['PROPOSED', 'ACTIVE'] as ('PROPOSED' | 'ACTIVE')[] } } };
const DELETE_BLOCKER_SELECT = {
  _count: { select: { farmerTransactions: true, buyerTransactions: true, contractsAsBuyer: LIVE_CONTRACT, contractsAsSeller: LIVE_CONTRACT } },
  wallet: { select: { _count: { select: { entries: true, captures: true } } } },
} as const;

export type UserDeleteBlocker = 'ADMIN' | 'TRANSACTIONS' | 'WALLET' | 'CONTRACTS';

export function userDeleteBlocker(u: {
  role: string;
  _count: { farmerTransactions: number; buyerTransactions: number; contractsAsBuyer?: number; contractsAsSeller?: number };
  wallet: { _count: { entries: number; captures?: number } } | null;
}): UserDeleteBlocker | null {
  if (u.role === 'ADMIN') return 'ADMIN';
  if (u._count.farmerTransactions + u._count.buyerTransactions > 0) return 'TRANSACTIONS';
  // A top-up we recorded but could not credit is their money too.
  if ((u.wallet?._count.entries ?? 0) + (u.wallet?._count.captures ?? 0) > 0) return 'WALLET';
  if ((u._count.contractsAsBuyer ?? 0) + (u._count.contractsAsSeller ?? 0) > 0) return 'CONTRACTS';
  return null;
}

export async function deleteUser(userId: string, actingAdminId: string) {
  if (userId === actingAdminId) {
    throw new ApiError(400, 'You cannot delete your own admin account');
  }

  return prisma.$transaction(async (tx) => {
    // THE LOCK COMES FIRST, AND IT IS WHAT MAKES THE CHECK MEAN ANYTHING.
    // The count used to be read outside the transaction, so a top-up that
    // committed a moment later was cascaded away with the account: money taken
    // and no record of whose it is, which is the one thing this guard exists
    // to stop.
    //
    // Both writes that would matter conflict with these two locks. A first
    // wallet, or a new deal, takes a key-share lock on the account row;
    // applyEntry takes FOR UPDATE on the wallet row itself. So a top-up either
    // gets here first, and the re-read below refuses the delete, or it waits
    // for this transaction and then fails against an account that is gone,
    // which is loud rather than silent.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    if (locked.length === 0) throw new ApiError(404, 'User not found');
    await tx.$queryRaw`SELECT id FROM "Wallet" WHERE "userId" = ${userId} FOR UPDATE`;

    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, role: true, ...DELETE_BLOCKER_SELECT },
    });

    switch (userDeleteBlocker(user)) {
      case 'ADMIN':
        throw new ApiError(403, 'Admin accounts cannot be deleted via the API');
      case 'TRANSACTIONS':
        throw new ApiError(409, 'User has transactions and cannot be hard-deleted');
      case 'WALLET':
        throw new ApiError(409, 'User has wallet history and cannot be hard-deleted: that is money they paid us');
      case 'CONTRACTS':
        throw new ApiError(409, 'User has a proposed or running supply contract. End it first.');
    }

    const agent = await tx.agentConfig.findUnique({ where: { userId } });
    if (agent) {
      await tx.negotiation.deleteMany({
        where: { OR: [{ farmerAgentId: agent.id }, { buyerAgentId: agent.id }] },
      });
    }
    await tx.user.delete({ where: { id: userId } });

    return { id: userId, email: user.email };
  });
}

// =============================================================================
// DEMO DATA — the seeded accounts, and what they left behind
// =============================================================================
// SCOPED TO THE DEMO ACCOUNTS (2026-09-23). Until now this deleted EVERY
// shipment, transaction, retail order, payment, negotiation, bid, listing and
// notification on the platform, real ones included, and kept only the
// accounts. Under a name like "purge demo data" that is a production wipe one
// click away, which is why it had no button for as long as it read like that.
// What it takes now is the demo accounts themselves and the rows that belong
// to them: their lots, the deals and bids on those lots, their shop orders and
// payments, their demand and offers, their notifications.
//
// A lot that is demo takes the real buyer's bid on it with it. That bid is an
// offer on something that never existed, and the lot cannot go without it.
//
// NOTHING RAZORPAY HAS TOUCHED. If a captured payment, a shop payment or a
// wallet top-up is caught in the set, the whole purge is refused and nothing
// is deleted: real money against a demo account is not something to tidy away
// in a transaction, it is something for a person to look at.
//
// Ordering matters: transactions restrict-FK onto listings, orders and users,
// so activity rows go first and users last. Wallets, addresses, profiles and
// enquiries cascade with the user row and are not listed here.
//
// Logistics partners, the waitlist, the input and equipment catalogues and the
// audit log are left alone.

const DEMO_EMAIL_SUFFIX = '@cropbid.test';

// A negotiation held by a demo account's agent, or on a demo lot or bid. The
// agent config cascades with the user and negotiations restrict-FK onto it, so
// the agent's own negotiations have to go explicitly or the user cannot.
const negotiationWhere = (userIds: string[], listingIds: string[], bidIds: string[]) => ({
  OR: [
    { listingId: { in: listingIds } },
    { bidId: { in: bidIds } },
    { farmerAgent: { userId: { in: userIds } } },
    { buyerAgent: { userId: { in: userIds } } },
  ],
});

// An offer restrict-FKs onto the listing and the bid it minted, so a demo lot
// cannot go while an offer points at it, whoever made the offer.
const offerWhere = (userIds: string[], listingIds: string[], bidIds: string[]) => ({
  OR: [
    { listingId: { in: listingIds } },
    { bidId: { in: bidIds } },
    { farmerId: { in: userIds } },
    { requirement: { buyerId: { in: userIds } } },
  ],
});

// One pass over the database, shared by the preview and the purge, so what an
// admin is shown is the set that would actually go.
async function collectDemoData(actingAdminId: string, extraEmails: string[]) {
  const users = await prisma.user.findMany({
    where: {
      id: { not: actingAdminId },
      // No admin, ever, not only the one pressing the button. CropBid's own
      // production admin signs in as admin@cropbid.test, so "every demo email"
      // includes a colleague's ops account, and one click would delete it.
      role: { not: 'ADMIN' },
      OR: [
        { email: { endsWith: DEMO_EMAIL_SUFFIX } },
        ...(extraEmails.length > 0 ? [{ email: { in: extraEmails } }] : []),
      ],
    },
    select: { id: true, email: true },
  });
  const userIds = users.map((u) => u.id);

  const listings = await prisma.listing.findMany({
    where: { farmer: { userId: { in: userIds } } },
    select: { id: true },
  });
  const listingIds = listings.map((l) => l.id);

  const transactions = await prisma.transaction.findMany({
    where: {
      OR: [
        { farmerId: { in: userIds } },
        { buyerId: { in: userIds } },
        { listingId: { in: listingIds } },
      ],
    },
    select: { id: true, razorpayPaymentId: true },
  });
  const transactionIds = transactions.map((t) => t.id);

  const retailOrders = await prisma.retailOrder.findMany({
    where: { OR: [{ buyerId: { in: userIds } }, { sellerId: { in: userIds } }] },
    select: { id: true },
  });
  const retailOrderIds = retailOrders.map((o) => o.id);

  // A payment opened by a demo shopper, or one covering a demo shop's order.
  //
  // NEVER ONE THAT ALSO COVERS AN ORDER WE ARE KEEPING. A basket is paid once
  // across however many shops it holds (CLAUDE.md section 3c), so one payment
  // can cover a demo shop's order and a real shop's order together. Taking it
  // because of the demo half would cancel the real shop's payment session,
  // which is exactly the real data this is supposed to leave alone.
  const retailPayments = await prisma.retailPayment.findMany({
    where: {
      OR: [
        { buyerId: { in: userIds } },
        { orders: { some: { id: { in: retailOrderIds } } } },
      ],
      NOT: { orders: { some: { id: { notIn: retailOrderIds } } } },
    },
    select: { id: true, razorpayPaymentId: true },
  });

  const bids = await prisma.bid.findMany({
    where: { OR: [{ buyerId: { in: userIds } }, { listingId: { in: listingIds } }] },
    select: { id: true },
  });
  const bidIds = bids.map((b) => b.id);

  const [shipments, negotiations, notifications, requirements, offers, walletTopUps, paidRetailOrders, captures, sellerPayments] = await Promise.all([
    prisma.shipment.count({ where: { transactionId: { in: transactionIds } } }),
    prisma.negotiation.count({ where: negotiationWhere(userIds, listingIds, bidIds) }),
    prisma.notification.count({ where: { userId: { in: userIds } } }),
    prisma.buyerRequirement.count({ where: { buyerId: { in: userIds } } }),
    prisma.requirementOffer.count({ where: offerWhere(userIds, listingIds, bidIds) }),
    prisma.walletEntry.count({
      where: { wallet: { userId: { in: userIds } }, razorpayPaymentId: { not: null } },
    }),
    // Its own payment row may sit outside the set, above, so the order says so
    // itself.
    prisma.retailOrder.count({ where: { id: { in: retailOrderIds }, paidAt: { not: null } } }),
    // A capture can be all there is: a payment for the wrong amount, say, marks
    // nothing above as paid.
    prisma.paymentCapture.count({
      where: {
        OR: [
          { transactionId: { in: transactionIds } },
          { retailPaymentId: { in: retailPayments.map((p) => p.id) } },
          { wallet: { userId: { in: userIds } } },
        ],
      },
    }),
    // Recording that a demo sale owed nothing is not money.
    prisma.sellerPayment.count({ where: { transactionId: { in: transactionIds }, amountPaise: { gt: 0 } } }),
  ]);

  return {
    ids: { userIds, listingIds, transactionIds, retailOrderIds, bidIds, retailPaymentIds: retailPayments.map((p) => p.id) },
    emails: users.map((u) => u.email),
    counts: {
      users: users.length,
      listings: listings.length,
      transactions: transactions.length,
      retailOrders: retailOrders.length,
      retailPayments: retailPayments.length,
      bids: bids.length,
      shipments,
      negotiations,
      notifications,
      requirements,
      requirementOffers: offers,
    },
    // Why it would be refused, empty when it would not be.
    paid: {
      transactions: transactions.filter((t) => t.razorpayPaymentId != null).length,
      retailPayments: retailPayments.filter((p) => p.razorpayPaymentId != null).length,
      retailOrders: paidRetailOrders,
      walletTopUps,
      captures,
      sellerPayments,
    },
  };
}

// Money against a demo account is a thing for a person to look at, not to
// tidy away inside a delete transaction.
function refusePaid(paid: {
  transactions: number; retailPayments: number; retailOrders: number; walletTopUps: number; captures: number; sellerPayments: number;
}) {
  if (Object.values(paid).every((n) => n === 0)) return;
  throw new ApiError(409,
    `Real payments are attached to this data (${paid.transactions} deals, ${paid.retailPayments} shop payments, ${paid.retailOrders} paid shop orders, ${paid.walletTopUps} wallet top-ups, ${paid.captures} recorded payments, ${paid.sellerPayments} seller payments). Nothing was deleted.`);
}

// What the panel shows before anyone presses anything.
export async function previewDemoData(actingAdminId: string, extraEmails: string[] = []) {
  const { counts, paid, emails } = await collectDemoData(actingAdminId, extraEmails);
  return { counts, paid, accounts: emails.slice(0, 50), demoSuffix: DEMO_EMAIL_SUFFIX };
}

export async function purgeDemoData(actingAdminId: string, extraEmails: string[] = []) {
  const { ids, counts, paid } = await collectDemoData(actingAdminId, extraEmails);

  refusePaid(paid);

  if (counts.users === 0) {
    return { deleted: Object.fromEntries(Object.keys(counts).map((k) => [k, 0])) as Record<string, number> };
  }

  const { userIds, listingIds, transactionIds, retailOrderIds, retailPaymentIds, bidIds } = ids;

  return prisma.$transaction(async (tx) => {
    // The set above was read outside this transaction, so a capture that
    // commits in between would otherwise be deleted by ids collected before it
    // existed: the money stays collected and the record of it goes. Two
    // measures, because the two writes are different shapes.
    //
    // FIRST, THE LOCKS. A first wallet, or a new deal, takes a key-share lock
    // on the account row and applyEntry takes FOR UPDATE on the wallet row, so
    // a top-up arriving now waits for this transaction and then finds the
    // account gone, rather than landing inside it.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ANY(${userIds}) FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Wallet" WHERE "userId" = ANY(${userIds}) FOR UPDATE`;

    const walletTopUps = await tx.walletEntry.count({
      where: { wallet: { userId: { in: userIds } }, razorpayPaymentId: { not: null } },
    });
    const walletCaptures = await tx.paymentCapture.count({ where: { wallet: { userId: { in: userIds } } } });
    if (walletTopUps + walletCaptures > 0) {
      refusePaid({ transactions: 0, retailPayments: 0, retailOrders: 0, walletTopUps, captures: walletCaptures, sellerPayments: 0 });
    }

    // SECOND, THE DELETES THEMSELVES CARRY THE RULE. A capture is an UPDATE of
    // a row we already hold the id of, which no lock above covers: under READ
    // COMMITTED the DELETE would wait for it and then remove the row it had
    // just paid for. So each delete takes only rows that money has not
    // reached, and a short count means one slipped in and the whole purge
    // rolls back with nothing deleted.
    const paidNow = () => {
      throw new ApiError(409, 'A payment landed while this was running, so nothing was deleted. Open the panel again to see what is left.');
    };

    // Each deal and shop payment first, locked, so a capture arriving now waits
    // and then finds nothing to pay, or is already here and stops this.
    await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ANY(${transactionIds}) ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "RetailPayment" WHERE id = ANY(${retailPaymentIds}) ORDER BY id FOR UPDATE`;

    const shipments = await tx.shipment.deleteMany({ where: { transactionId: { in: transactionIds } } });
    await tx.sellerPayment.deleteMany({ where: { transactionId: { in: transactionIds }, amountPaise: 0 } });

    const transactions = await tx.transaction.deleteMany({
      where: { id: { in: transactionIds }, razorpayPaymentId: null, captures: { none: {} }, sellerPayment: null },
    });
    if (transactions.count !== transactionIds.length) paidNow();

    const requirementOffers = await tx.requirementOffer.deleteMany({ where: offerWhere(userIds, listingIds, bidIds) });
    const requirements = await tx.buyerRequirement.deleteMany({ where: { buyerId: { in: userIds } } });

    // Payments before the orders they cover, and both before the users they
    // point at.
    const retailPayments = await tx.retailPayment.deleteMany({
      where: { id: { in: retailPaymentIds }, razorpayPaymentId: null, captures: { none: {} } },
    });
    if (retailPayments.count !== retailPaymentIds.length) paidNow();

    const retailOrders = await tx.retailOrder.deleteMany({
      where: { id: { in: retailOrderIds }, paidAt: null },
    });
    if (retailOrders.count !== retailOrderIds.length) paidNow();

    const negotiations = await tx.negotiation.deleteMany({ where: negotiationWhere(userIds, listingIds, bidIds) });
    const bids = await tx.bid.deleteMany({ where: { id: { in: bidIds } } });
    const listings = await tx.listing.deleteMany({ where: { id: { in: listingIds } } });
    const notifications = await tx.notification.deleteMany({ where: { userId: { in: userIds } } });
    const users = await tx.user.deleteMany({ where: { id: { in: userIds } } });

    return {
      deleted: {
        shipments: shipments.count,
        transactions: transactions.count,
        requirementOffers: requirementOffers.count,
        requirements: requirements.count,
        retailPayments: retailPayments.count,
        retailOrders: retailOrders.count,
        negotiations: negotiations.count,
        bids: bids.count,
        listings: listings.count,
        notifications: notifications.count,
        users: users.count,
      },
    };
  });
}

// =============================================================================
// PARTNER APPLICATIONS — the approval queue
// =============================================================================
// Sellers (FarmerProfile) and buyers (BuyerProfile) apply through onboarding
// and wait in PartnerStatus.SUBMITTED. Admins work the queue here: list it,
// then approve / send back / reject. Every decision is audited and the
// applicant is notified in-app and (when they have an email) by mail.
//
// The two profile tables stay separate — merging them into one "applications"
// table would be a real migration for zero behaviour — so the queue is built
// by querying both and merging in memory. Fine at admin-queue scale: the hot
// filter (SUBMITTED/NEEDS_INFO) is served by the (status, submittedAt) index
// and the merged set is capped.

const PARTNER_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const;
type PartnerStatusValue = (typeof PARTNER_STATUSES)[number];

const APPLICANT_FIELDS = {
  select: { id: true, name: true, phone: true, email: true, location: true, country: true, createdAt: true, trustScore: true },
} as const;

export async function listPartnerApplications(status?: string, kind?: string, limit = 20, offset = 0) {
  const statusFilter = status && PARTNER_STATUSES.includes(status as PartnerStatusValue)
    ? { status: status as PartnerStatusValue }
    : {};

  // Cap what we pull from each table before merging. 500 per side is far past
  // any queue an admin will actually work through in one sitting.
  const CAP = 500;

  const [sellers, buyers] = await Promise.all([
    kind === 'BUYER' ? [] : prisma.farmerProfile.findMany({
      where: statusFilter,
      include: { user: APPLICANT_FIELDS },
      orderBy: { submittedAt: 'asc' },
      take: CAP,
    }),
    kind === 'SELLER' ? [] : prisma.buyerProfile.findMany({
      where: statusFilter,
      include: { user: APPLICANT_FIELDS },
      orderBy: { submittedAt: 'asc' },
      take: CAP,
    }),
  ]);

  const rows = [
    // The queue says WHETHER a seller can be paid, never how. A reviewer
    // works through a list of applications and has no business reading forty
    // account numbers to decide one application; the one they are actually
    // paying is fetched on its own, and that read is audited.
    ...sellers.map(({ payoutUpiId, payoutAccountName, payoutAccountNumber, payoutIfsc, ...p }) => ({
      kind: 'SELLER' as const,
      ...p,
      hasPayoutDetails: hasPayoutDetails({ payoutUpiId, payoutAccountName, payoutAccountNumber, payoutIfsc }),
    })),
    ...buyers.map((p) => ({ kind: 'BUYER' as const, ...p })),
  ].sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime());

  return {
    applications: rows.slice(offset, offset + limit),
    total: rows.length,
  };
}

// Tab badges for the queue page: how many applications sit in each status,
// across both tables.
export async function getPartnerCounts() {
  const [sellerGroups, buyerGroups] = await Promise.all([
    prisma.farmerProfile.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.buyerProfile.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const counts: Record<string, number> = {};
  for (const s of PARTNER_STATUSES) counts[s] = 0;
  for (const g of [...sellerGroups, ...buyerGroups]) {
    counts[g.status] = (counts[g.status] || 0) + g._count._all;
  }
  return counts;
}

interface ReviewInput {
  kind: 'SELLER' | 'BUYER';
  profileId: string;
  action: 'APPROVE' | 'REQUEST_INFO' | 'REJECT' | 'SUSPEND' | 'REINSTATE';
  note?: string;
  adminId: string;
}

// Which statuses each action may act on. Guards against double-clicks and two
// admins working the same row: the second decision hits a 409, not a silent
// overwrite of the first.
const ACTION_RULES: Record<ReviewInput['action'], { from: PartnerStatusValue[]; to: PartnerStatusValue; needsNote: boolean }> = {
  APPROVE:      { from: ['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_INFO'], to: 'APPROVED',   needsNote: false },
  REQUEST_INFO: { from: ['SUBMITTED', 'UNDER_REVIEW'],               to: 'NEEDS_INFO', needsNote: true },
  REJECT:       { from: ['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_INFO'], to: 'REJECTED',   needsNote: true },
  SUSPEND:      { from: ['APPROVED'],                                to: 'SUSPENDED',  needsNote: true },
  REINSTATE:    { from: ['SUSPENDED'],                               to: 'APPROVED',   needsNote: false },
};

const DECISION_COPY: Record<PartnerStatusValue, { title: string; message: (note?: string) => string }> = {
  APPROVED: {
    title: 'Application approved — you are live',
    message: () => 'Welcome to CropBid. Your partner dashboard is now unlocked.',
  },
  NEEDS_INFO: {
    title: 'Your application needs one more thing',
    message: (note) => note || 'A reviewer needs more information. Open your application to see what is missing.',
  },
  REJECTED: {
    title: 'Application declined',
    message: (note) => note || 'Your application was declined. You can edit and resubmit it.',
  },
  SUSPENDED: {
    title: 'Your partner account is suspended',
    message: (note) => note || 'An admin has suspended your partner account. Contact support.',
  },
  SUBMITTED: { title: '', message: () => '' },     // never sent
  UNDER_REVIEW: { title: '', message: () => '' },  // never sent
};

// =============================================================================
// resetUserPassword — for somebody who rings up locked out
// =============================================================================
// The account that calls support is usually the one forgot-password cannot
// help: sign-up takes a phone number OR an email (CLAUDE.md §4), the reset
// link is emailed, and a phone-only account has no email to send it to. So an
// admin sets a temporary password and reads it back down the line.
//
// WHAT MAKES THAT SAFE IS WHAT THE PASSWORD CAN DO. It signs the user in and
// nothing else: `mustChangePassword` rides in the access token and the
// authenticate middleware refuses every request but the change itself, so a
// password an admin has spoken aloud cannot become a working account. It stops
// working the moment the user picks their own, which is the only thing that
// clears the flag.
//
// THE PLAINTEXT IS RETURNED ONCE AND NEVER STORED. The column holds the bcrypt
// hash like any other password, so asking again means resetting again.
//
// THE AUDIT ROW IS WRITTEN FIRST, AND NOT THROUGH recordAudit, for the same
// reason as the payout read below: recordAudit swallows its own failures, and
// here the log IS the control. If it cannot be written, no password is set.
//
// NOT ANOTHER ADMIN, AND NOT YOURSELF. An admin account is the one where this
// would be a way to take over somebody else's access rather than restore their
// own, and it is refused for the same reason deleting one is. Your own
// password is changed by knowing it, on the account page.
export async function resetUserPassword(adminId: string, userId: string) {
  if (userId === adminId) {
    throw new ApiError(400, 'Change your own password from your account page');
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true, suspended: true },
  });
  if (!user) throw new ApiError(404, 'User not found');
  if (user.role === 'ADMIN') {
    throw new ApiError(403, 'Admin passwords cannot be reset from here');
  }

  const tempPassword = generateTempPassword();
  const hashed = await bcrypt.hash(tempPassword, 12);

  // ONE TRANSACTION, both writes. The log is the control here, so a reset with
  // no record of who did it must not exist; and a record of a reset that did
  // not happen is its own kind of lie, which is what a separate insert left
  // behind when the update afterwards failed. Review caught the second half.
  await prisma.$transaction([
    prisma.auditLog.create({
      data: {
        actorId: adminId,
        actorRole: 'ADMIN',
        action: 'admin.user.password_reset',
        entityType: 'User',
        entityId: user.id,
        // Never the password itself, temporary or not: an audit table holding a
        // working credential is a second place to steal it from.
        metadata: { email: user.email, role: user.role, suspended: user.suspended },
      },
    }),
    prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        mustChangePassword: true,
        // Which reset this is. A session allowed to skip the current-password
        // check carries the same stamp, so one minted by an earlier reset is
        // not proof for this one.
        passwordResetAt: new Date(),
        // Every session this account had is over: the reset exists because
        // somebody lost their way in, and if that is because the account was
        // taken, whoever took it goes with it. Any emailed reset link still in
        // flight dies too, since the password it would set is no longer the one
        // the user has been told.
        refreshToken: null,
        passwordResetToken: null,
        passwordResetExpires: null,
      },
    }),
  ]);

  // Many resets from one admin in an hour is a takeover in progress
  // (securityAlert.service). Counted from the row just committed.
  void checkPasswordResetVolume(adminId);

  return { id: user.id, name: user.name, tempPassword };
}

// =============================================================================
// getSellerPayoutDetails — the one way these columns leave the server
// =============================================================================
// Payouts are manual (CLAUDE.md §6), so somebody with an admin account opens a
// banking app and types this in. That is a legitimate need and a standing
// temptation both, which is why it is one endpoint rather than a field on a
// list, and why every call leaves a row saying who looked at whose account.
//
// THE AUDIT ROW IS WRITTEN FIRST, AND NOT THROUGH recordAudit. recordAudit
// swallows its own failures by design, so a logging outage would quietly turn
// this into an unlogged read of everybody's bank details. Here the log IS the
// control: if it cannot be written, the details are not shown.
export async function getSellerPayoutDetails(adminId: string, profileId: string) {
  const profile = await prisma.farmerProfile.findUnique({
    where: { id: profileId },
    select: {
      id: true,
      userId: true,
      sellerType: true,
      businessName: true,
      payoutUpiId: true,
      payoutAccountName: true,
      payoutAccountNumber: true,
      payoutIfsc: true,
      user: { select: { name: true } },
    },
  });

  if (!profile) throw new ApiError(404, 'Seller not found');

  await prisma.auditLog.create({
    data: {
      actorId: adminId,
      actorRole: 'ADMIN',
      action: 'seller.payout_details.viewed',
      entityType: 'FarmerProfile',
      entityId: profile.id,
      metadata: {
        sellerUserId: profile.userId,
        // What was on file when it was read, so a later dispute about which
        // account the money went to has both halves of the story. The values
        // themselves stay out of it: an audit table that copies every account
        // number is a second place to steal them from.
        hasPayoutDetails: hasPayoutDetails(profile),
      },
    },
  });

  // One admin opening many of these in an hour is how a stolen admin session
  // looks (securityAlert.service). Counted from the row just written.
  void checkPayoutReadVolume(adminId);

  // Stored encrypted; opened only here, after the read is on the record.
  const opened = openPayoutColumns(profile);
  return {
    id: profile.id,
    sellerName: profile.businessName || profile.user.name,
    payoutUpiId: opened.payoutUpiId,
    payoutAccountName: opened.payoutAccountName,
    payoutAccountNumber: opened.payoutAccountNumber,
    payoutIfsc: profile.payoutIfsc,
    hasPayoutDetails: hasPayoutDetails(profile),
  };
}

export async function reviewPartnerApplication(input: ReviewInput) {
  const rule = ACTION_RULES[input.action];
  if (!rule) throw new ApiError(400, 'Unknown review action');
  if (rule.needsNote && !input.note?.trim()) {
    throw new ApiError(400, 'A note to the applicant is required for this action');
  }
  // The note belongs to the actions that ask for one. Sent with any other, it
  // is text typed for a different decision: a reason written for Reject,
  // then Approve pressed instead, went out in the approval email as the
  // reviewer's note. So it is dropped, from the email, the bell and the log.
  const note = rule.needsNote ? input.note!.trim() : undefined;

  const table = input.kind === 'SELLER' ? prisma.farmerProfile : prisma.buyerProfile;
  const profile = await (table as typeof prisma.farmerProfile).findUnique({
    where: { id: input.profileId },
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!profile) throw new ApiError(404, 'Application not found');
  if (!rule.from.includes(profile.status as PartnerStatusValue)) {
    throw new ApiError(409, `Cannot ${input.action.toLowerCase().replace('_', ' ')} an application in status ${profile.status}`);
  }

  // Apply the decision against the EXACT status that was just read and
  // reviewed, not merely against the set this action allows. The read-then-write version made the 409 promised
  // by ACTION_RULES decorative: two admins clicking at once, or an applicant
  // resubmitting mid-review, both validate the same old status and then write
  // by profile id, so the last write silently buries the first one.
  //
  // `rule.from` is too loose to be the guard: REQUEST_INFO's destination sits
  // inside APPROVE's allowed set, so two overlapping decisions would both pass
  // it and the later one would still bury the earlier. Pinning the exact
  // observed value also catches an applicant resubmitting mid-review — the row
  // moves to SUBMITTED, which rule.from would have waved through, approving
  // fields nobody looked at.
  // The decision and the role promotion commit TOGETHER or not at all.
  //
  // They were two separate writes, which left a hole: if the promotion failed
  // after the profile went APPROVED, the applicant was approved without the
  // role, and a retry could not repair it because APPROVE no longer accepts an
  // already-APPROVED row. The reviewer's only remaining move was the database.
  const claimed = await prisma.$transaction(async (tx) => {
    const table = input.kind === 'SELLER' ? tx.farmerProfile : tx.buyerProfile;

    const decided = await (table as typeof prisma.farmerProfile).updateMany({
      where: { id: input.profileId, status: profile.status },
      data: {
        status: rule.to,
        statusNote: note ?? null,
        reviewedAt: new Date(),
        reviewedById: input.adminId,
        // Approval doubles as the legacy verified badge.
        ...(rule.to === 'APPROVED' ? { verified: true } : {}),
      },
    });
    if (decided.count === 0) return decided;

    // APPROVAL IS WHAT GRANTS THE ROLE.
    //
    // An applicant fills the form from a signed-in CONSUMER account, so
    // approving them has to promote them or they sit approved and still a
    // shopper, holding a profile they cannot use. Admin-only by construction:
    // the route above is requireRole('ADMIN').
    //
    // Scoped to a row still at CONSUMER so it can never demote an ADMIN or flip
    // an approved seller into a buyer if someone files both applications. A
    // zero count there is NOT a failure: it means the account already holds a
    // partner role, which is the ordinary resubmission and second-application
    // case, and the approval itself still stands.
    if (rule.to === 'APPROVED') {
      await tx.user.updateMany({
        where: { id: profile.user.id, role: 'CONSUMER' },
        data: { role: input.kind === 'SELLER' ? 'FARMER' : 'BUYER' },
      });
    }

    return decided;
  });
  if (claimed.count === 0) {
    // Somebody moved the row between the read above and this write. Re-read so
    // the message names the status it actually lost to, not the stale one.
    const now = await (table as typeof prisma.farmerProfile).findUnique({
      where: { id: input.profileId },
      select: { status: true },
    });
    throw new ApiError(409, `Cannot ${input.action.toLowerCase().replace('_', ' ')} an application in status ${now?.status ?? 'UNKNOWN'}`);
  }
  const updated = await (table as typeof prisma.farmerProfile).findUnique({
    where: { id: input.profileId },
  });

  await recordAudit({
    actorId: input.adminId,
    actorRole: 'ADMIN',
    action: `partner.application.${input.action.toLowerCase()}`,
    entityType: input.kind === 'SELLER' ? 'FarmerProfile' : 'BuyerProfile',
    entityId: input.profileId,
    metadata: { from: profile.status, to: rule.to, note: note ?? null },
  });

  const copy = DECISION_COPY[rule.to];
  if (copy.title) {
    // Best-effort, like the email below it. The decision is already committed
    // by this point, so throwing here would hand the admin an error for a
    // review that did in fact go through — and their retry would now hit the
    // 409 above, leaving the row correct but the screen insisting otherwise.
    // A logged failure plus the email is the better half of that trade.
    await createNotification({
      userId: profile.user.id,
      type: 'PARTNER_APPLICATION',
      title: copy.title,
      message: copy.message(note),
      data: { status: rule.to },
    }).catch((err) => console.error('[partner] decision notification failed:', err?.message || err));
    if (profile.user.email) {
      // Fire-and-forget: a mail outage must never block the review action.
      sendPartnerStatusEmail(profile.user.email, {
        name: profile.user.name,
        // Safe: copy.title is only non-empty for the four actionable states.
        status: rule.to as 'APPROVED' | 'NEEDS_INFO' | 'REJECTED' | 'SUSPENDED',
        note,
      }).catch((err) => console.error('[partner] status email failed:', err?.message || err));
    }
  }

  return updated;
}

// =============================================================================
// NEEDS ATTENTION — the ops triage queue
// =============================================================================
// What ops has to do something about, derived from state rather than from a
// worklist table. Nothing here is a stored flag, so an item cannot get stuck
// "open" after the underlying thing was handled, and it cannot be lost if the
// notification that announced it failed to send.
//
// One source today: deals with no shipment, which on a deal where the buyer
// pays towards delivery starts as a quote to send (utils/freight.ts). CropBid arranges the freight on
// every deal (CLAUDE.md §2a), so an unbooked deal is unstarted work. Disputes
// and KYC failures belong here too when those states exist; add them as more
// queries into the same shape rather than inventing a triage table.
// The queue's rule, shared by the page of items and the count, so the panel's
// "N items" is the whole queue rather than however many fit on one page.
const AWAITING_TRANSPORT = {
  shipment: null,
  // A cancelled or refunded deal is not freight waiting to move. CANCELLED is a
  // shop order called off before payment (§3d); leaving it out made every
  // cancelled household lot sit in this queue for good. A released one has been
  // delivered, and bookShipment refuses it: if its delivery was never priced,
  // that is settled in the sellers-to-pay queue.
  paymentStatus: { notIn: ['REFUNDED', 'CANCELLED', 'RELEASED'] as ('REFUNDED' | 'CANCELLED' | 'RELEASED')[] },
};

export async function countAttentionItems() {
  const [transport, issues, sellers] = await Promise.all([
    prisma.transaction.count({ where: AWAITING_TRANSPORT }),
    countPaymentIssues(),
    countSellersToPay(),
  ]);
  return transport + (issues > 0 ? 1 : 0) + (sellers > 0 ? 1 : 0);
}

// Money first: one line each for the two money queues, which have their own
// page, so a long one cannot push every delivery off this panel.
async function moneyAttentionItems() {
  const [issues, sellers] = await Promise.all([countPaymentIssues(), countSellersToPay()]);
  const line = (type: string, count: number, desc: string, href: string) => ({
    type, id: `${count}`, desc, sla: '', cta: 'Open Money', href, transactionId: null, createdAt: null,
  });
  return [
    ...(issues > 0
      ? [line('PAYMENTS TO CHECK', issues, issues === 1 ? 'payment arrived that needs checking' : 'payments arrived that need checking', '/admin/money')]
      : []),
    ...(sellers > 0
      ? [line('SELLERS TO PAY', sellers, sellers === 1 ? 'finished sale has no seller payment recorded' : 'finished sales have no seller payment recorded', '/admin/money?show=sellers')]
      : []),
  ];
}

export async function getAttentionItems(limit = 20) {
  const money = await moneyAttentionItems();
  const awaitingTransport = await prisma.transaction.findMany({
    where: AWAITING_TRANSPORT,
    orderBy: { createdAt: 'asc' }, // oldest first: that is the one aging
    take: limit,
    include: {
      listing: { select: { cropName: true, unit: true } },
      farmer: { select: { name: true } },
      buyer: { select: { name: true } },
      bid: { select: { quantity: true, deliveryAddress: true } },
    },
  });

  const now = Date.now();

  const deliveries = awaitingTransport.map((tx) => {
    const ageHours = Math.floor((now - tx.createdAt.getTime()) / 3_600_000);
    // A deal where the buyer pays towards delivery needs pricing before the
    // buyer can pay at all, so it is a quote, not yet a booking. Same page.
    const needsQuote = !tx.retailOrderId && buyerPaysFreight(tx.freightPaidBy) && tx.freightQuote == null;
    return {
      type: needsQuote ? 'NEEDS DELIVERY QUOTE' : 'NEEDS TRANSPORT',
      id: `#T-${tx.id.slice(-6).toUpperCase()}`,
      desc: `${tx.listing.cropName} · ${tx.bid?.quantity ?? '—'} ${tx.listing.unit.toLowerCase()} · ${tx.farmer.name} → ${tx.buyer.name}`,
      // Real elapsed time, not an invented SLA target. We have not committed to
      // a booking window anywhere, so claiming one on an ops screen would be
      // making up a promise the business has not made.
      sla: ageHours < 1 ? 'just now' : ageHours < 24 ? `${ageHours}h ago` : `${Math.floor(ageHours / 24)}d ago`,
      cta: needsQuote ? 'Quote delivery' : 'Book transport',
      href: `/admin/logistics/book/${tx.id}`,
      transactionId: tx.id,
      createdAt: tx.createdAt,
    };
  });

  return [...money, ...deliveries];
}
