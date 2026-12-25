// Subset of the API shapes the mobile app consumes.
// Mirrors client/src/types/index.ts — only the fields the app reads.

export type Role = 'FARMER' | 'BUYER' | 'CONSUMER' | 'ADMIN';
export type Unit = 'KG' | 'QUINTAL' | 'TONNE';
export type QualityGrade = 'A' | 'B' | 'C';
export type BidStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'COUNTERED' | 'EXPIRED';
export type ListingStatus = 'ACTIVE' | 'IN_AUCTION' | 'SOLD' | 'EXPIRED';
// Where a seller's or buyer's application sits in review. Mirrors the
// PartnerStatus enum in server/prisma/schema.prisma.
export type PartnerStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'NEEDS_INFO'
  | 'APPROVED'
  | 'REJECTED'
  | 'SUSPENDED';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  phone: string | null;
  location?: string | null;
  country: string;
  currency: string;
  avatar?: string | null;
  trustScore: number;
  /** Set when support reset this account's password and the user has not
   *  chosen their own yet. The app has no screen for that change, so signing
   *  in is refused and they are sent to the website (see endpoints.login). */
  mustChangePassword?: boolean;
  /** Which phone notifications this account wants (lib/phoneAlerts). Absent on
   *  a server from before they existed. */
  pushUpdates?: boolean;
  pushOffers?: boolean;
  farmerProfile?: {
    // WHAT KIND OF SELLER THIS IS. The model is called FarmerProfile for
    // historical reasons and holds all three kinds; `sellerType` is the column
    // that says which (CLAUDE.md §4: read it as a SELLER profile). The server
    // has always sent these — `farmerProfile: true` selects every column — and
    // this type simply never named them, so the app collapsed a kirana store
    // into "farmer" everywhere it showed a label.
    sellerType?: SellerType;
    /** What a shop trades as. A FARMER has none and is known by their own name. */
    businessName?: string | null;
    /** "vegetable", "kirana", "general", ... Only a shop has one. */
    shopType?: string | null;
    farmSizeAcres?: number;
    state?: string;
    cropsGrown?: string[];
    organicCertified?: boolean;
    // The partner application's lifecycle. A profile exists from the moment the
    // application is filed, so its presence means "applied", not "approved" —
    // only `status` says that. See lib/partner.ts.
    status?: PartnerStatus;
    statusNote?: string | null;
    /**
     * Where this seller is paid, ALWAYS MASKED on the way here: the account
     * number is dots plus its last four digits, the UPI id is dots plus its
     * provider. Enough to recognise, useless to anyone reading over a
     * shoulder. Only an admin sees the real values, through an endpoint that
     * audits every read. See server/src/services/payoutDetails.ts.
     */
    payoutUpiId?: string | null;
    payoutAccountName?: string | null;
    payoutAccountNumber?: string | null;
    payoutIfsc?: string | null;
    hasPayoutDetails?: boolean;
    /** Required on applications since 2026-10-07; null on older ones. */
    pan?: string | null;
    /** A farm's AgriStack Farmer ID, optional (2026-10-25). */
    farmerId?: string | null;
  } | null;
  buyerProfile?: {
    companyName?: string;
    companyType?: string;
    pan?: string | null;
    fssaiLicense?: string | null;
    iecCode?: string | null;
    status?: PartnerStatus;
    statusNote?: string | null;
  } | null;
}

/**
 * What makes a listing one of CropBid's own Fresh items (lib/fresh). Sent by the
 * server, so the app holds no copy of the list.
 */
export interface FreshInfo {
  key: string;
  category: 'veg' | 'fruits' | 'dairy';
  emoji: string;
  hi: string;
  mr: string;
  /** The sizes it is sold in. The first is also the step of the + and - buttons. */
  packsKg: number[];
  /** Milk: shown in litres, counted as one kilo a litre. */
  liquid: boolean;
}

export interface Listing {
  id: string;
  farmerId: string;
  // `sellerType` decides which lane a lot belongs to: a LOCAL_SHOP holds stock
  // and delivers today, everyone else is the next-morning mandi run. The server
  // has always sent it (PUBLIC_SELLER_SELECT); this type just never named it.
  farmer?: {
    sellerType?: SellerType;
    businessName?: string | null;
    shopType?: string | null;
    user?: Pick<User, 'id' | 'name' | 'trustScore' | 'avatar'>;
  };
  cropName: string;
  cropVariety: string | null;
  quantity: number;
  remainingQuantity: number;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnitMin: number;
  pricePerUnitMax: number;
  currency: string;
  directSaleEnabled: boolean;
  retailPricePerUnit: number | null;
  /** Who pays for delivery on a trade deal off this lot (lib/freight). */
  freightPaidBy?: FreightPayer;
  description: string | null;
  images: string[];
  organic: boolean;
  /** Set only on CropBid's own Fresh items. Absent from servers before them. */
  fresh?: FreshInfo | null;
  location: string;
  state: string;
  country: string;
  status: ListingStatus;
  harvestDate?: string | null;
  createdAt: string;
  matchScore?: number;
  _count?: { bids: number };
}

// --- The demand board (the reverse marketplace) -----------------------------
// A requirement is a buyer saying "I need this, at this price, by this date";
// farmers fill it outright or counter with their own price. Mirrors the shapes
// in client/src/types/index.ts, trimmed to the fields the app reads.

export type RequirementStatus = 'OPEN' | 'FULFILLED' | 'CLOSED' | 'EXPIRED';
export type RequirementOfferStatus =
  | 'PENDING' | 'COUNTERED' | 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN' | 'EXPIRED';
// PENDING waits on the buyer; COUNTERED waits on the seller, who accepts the
// buyer's price (buyerCounterPrice) or sends a new one.
/** INSTANT filled at the buyer's own price; COUNTER proposed the farmer's. */
export type RequirementOfferKind = 'INSTANT' | 'COUNTER';

// The counterparty-safe buyer shape the API returns on a requirement: company
// details only, never taxId, procurement volume, phone or email. It is absent
// entirely when the reader is another BUYER — the server redacts competitor
// identity, so treat a missing buyer as normal, not as an error.
export interface RequirementBuyer {
  id: string;
  name: string;
  trustScore: number;
  avatar: string | null;
  buyerProfile?: {
    companyName?: string | null;
    companyType?: string | null;
    country?: string;
    verified?: boolean;
  } | null;
}

export interface RequirementOfferFarmer {
  id: string;
  name: string;
  trustScore: number;
  avatar: string | null;
  farmerProfile?: { state?: string | null; organicCertified?: boolean; verified?: boolean } | null;
}

export interface BuyerRequirement {
  id: string;
  buyerId: string;
  buyer?: RequirementBuyer;
  cropName: string;
  cropVariety: string | null;
  quantity: number;
  /** What is still unfilled. A requirement can be filled in pieces. */
  remainingQuantity: number;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnit: number;
  currency: string;
  deliveryLocation: string;
  deliveryState: string;
  deliveryCountry?: string;
  neededBy: string | null;
  description: string | null;
  organic: boolean;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  // An exporter's request (server utils/exportSpec). When forExport is true the
  // delivery address above IS the port's city.
  forExport?: boolean;
  exportPort?: string | null;
  maxMoisturePct?: number | null;
  packing?: string | null;
  requiredDocs?: string[];
  /** A restaurant's request: every fill is negotiated, none at the posted price. */
  negotiateOnly?: boolean;
  /** Repeat orders: posts a fresh copy every N days; nextRepeatAt is when. */
  repeatEveryDays?: number | null;
  nextRepeatAt?: string | null;
  seriesId?: string | null;
  /** A restock list: items posted together share listId; listName is its label. */
  listId?: string | null;
  listName?: string | null;
  status: RequirementStatus;
  createdAt: string;
  updatedAt?: string;
  offers?: RequirementOffer[];
  // On the feed this counts ALL offers; on /my it counts only PENDING ones,
  // because that is the number the buyer has to act on.
  _count?: { offers: number };
}

export interface RequirementOffer {
  id: string;
  requirementId: string;
  requirement?: BuyerRequirement;
  farmerId: string;
  farmer?: RequirementOfferFarmer;
  kind: RequirementOfferKind;
  quantity: number;
  pricePerUnit: number;
  totalAmount: number;
  currency: string;
  message: string | null;
  status: RequirementOfferStatus;
  /** The buyer's price back while COUNTERED. */
  buyerCounterPrice?: number | null;
  listingId: string | null;
  bidId: string | null;
  createdAt: string;
  respondedAt: string | null;
}

/** What the feed can actually be narrowed by, as the server reports it. */
export interface RequirementFilterOptions {
  crops?: string[];
  states?: string[];
  buyerTypes?: string[];
}

export interface Bid {
  id: string;
  listingId: string;
  listing?: Listing;
  buyerId: string;
  buyer?: { id?: string; name: string; trustScore?: number; phone?: string | null; location?: string | null };
  bidPricePerUnit: number;
  totalAmount: number;
  quantity: number;
  currency: string;
  message: string | null;
  // Order fulfilment details — where to deliver and whom to call
  deliveryAddress?: string | null;
  contactPhone?: string | null;
  paymentTerms?: string | null;
  deliveryTerms?: string | null;
  /** Who pays for delivery if this bid is accepted. */
  freightPaidBy?: FreightPayer;
  /** Set on the answer to an accept: the deal it made. */
  transaction?: { id: string } | null;
  status: BidStatus;
  counterPrice: number | null;
  isAgentBid?: boolean;
  isDirectPurchase?: boolean;
  createdAt: string;
}

export interface Paginated<T> {
  listings: T[];
  pagination: { page: number; total: number; totalPages: number; hasMore: boolean };
}

// --- Transactions ---
export type PaymentStatus = 'AWAITING_PAYMENT' | 'ESCROW' | 'RELEASED' | 'REFUNDED' | 'CANCELLED';
// CANCELLED: called off before dispatch. A paid order that is called off goes
// to REFUNDED on the payment side instead, since money has to come back.
export type DeliveryStatus = 'PENDING' | 'IN_TRANSIT' | 'DELIVERED' | 'CONFIRMED' | 'CANCELLED';

export interface Transaction {
  id: string;
  listingId: string;
  listing?: Listing;
  bidId: string;
  bid?: Bid;
  farmerId: string;
  farmer?: { id: string; name: string; trustScore: number };
  buyerId: string;
  buyer?: { id: string; name: string; trustScore: number };
  finalPricePerUnit: number;
  totalAmount: number;
  currency: string;
  platformFeePercent: number;
  platformFeeAmount: number;
  paymentStatus: PaymentStatus;
  deliveryStatus: DeliveryStatus;
  // Retail only: the shop order this lot was bought in, which is what the
  // shopper pays for. Null for trade deals and for retail orders placed
  // before shop orders existed.
  retailOrder?: RetailOrderSummary | null;
  // The carrier booking, once ops has made one (CLAUDE.md §2a). Carrier
  // identity is stripped by the server; only the status reaches a trader.
  shipment?: { status: string } | null;
  /** Delivery terms as accepted, with the shares worked out on the server. */
  freightPaidBy?: FreightPayer;
  freight?: FreightSummary;
  createdAt: string;
}

/** Who pays for delivery on a trade deal: the seller, half each, or the buyer. */
export type FreightPayer = 'FARMER' | 'SPLIT' | 'BUYER';

export interface FreightSummary {
  paidBy: FreightPayer;
  /** The quote, or the booked cost on a seller-pays deal. Null until priced. */
  amount: number | null;
  buyerShare: number | null;
  sellerShare: number | null;
  /** The buyer owes a share ops have not quoted yet, so they cannot pay. */
  awaitingQuote: boolean;
  /** Goods plus the buyer's share. Null while that share is unknown. */
  buyerPays: number | null;
  /** Goods minus the fee minus the seller's share. Null until priced. */
  sellerReceives: number | null;
}

export interface RetailOrderSummary {
  id: string;
  itemsTotal: number;
  /** Charged once per shop order under the free-delivery threshold. Kept by CropBid. */
  deliveryFee: number;
  /** Flat, once per shop order. Kept by CropBid. Absent from servers before 2026-11-22. */
  handlingFee?: number;
  /** itemsTotal + deliveryFee + handlingFee: the one amount the shopper pays. */
  totalAmount: number;
  currency: string;
  paidAt: string | null;
  /** The shop this order was placed with, so a cancellation can name who made it. */
  sellerId: string;
  /** Set when the order was called off before the shop sent it. */
  cancelledAt: string | null;
  /** Who called it off: compare with your own id to say "you cancelled this". */
  cancelledById: string | null;
  cancelReason: string | null;
  _count: { transactions: number };
}

/** What POST /retail-orders answers with: one shop's order, lots included. */
export interface RetailOrder {
  id: string;
  itemsTotal: number;
  deliveryFee: number;
  handlingFee?: number;
  totalAmount: number;
  currency: string;
  transactions: { id: string; bidId: string; listingId: string; totalAmount: number }[];
}

/** GET /browse/retail-rules: the numbers the basket has to agree with the server on. */
export interface RetailRules {
  freeDeliveryFrom: number;
  deliveryFee: number;
  /** Per shop order, whatever it comes to. Absent from servers before 2026-11-22, which charge none. */
  handlingFee?: number;
  currency: string;
  /**
   * False while the payment gateway is not connected. Absent from servers that
   * predate it, which is not a no: only an explicit false stops an order.
   */
  paymentsEnabled?: boolean;
}

export interface TransactionStats {
  total: number;
  inEscrow: number;
  released: number;
  refunded: number;
  totalRevenue: number;
}

// --- AI agent ---
export type NegotiationStyle = 'AGGRESSIVE' | 'BALANCED' | 'CONSERVATIVE';
export type NegotiationOutcome = 'IN_PROGRESS' | 'DEAL' | 'NO_DEAL';

export interface AgentConfig {
  id: string;
  userId: string;
  agentType: 'FARMER_AGENT' | 'BUYER_AGENT';
  autoNegotiate: boolean;
  active: boolean;
  minPrice: number | null;
  maxPrice: number | null;
  preferredCrops: string[];
  maxDistanceKm: number | null;
  autoAcceptThreshold: number | null;
  negotiationStyle: NegotiationStyle;
}

export interface Negotiation {
  id: string;
  listingId: string;
  listing?: Listing & { farmer?: { user?: { id: string; name: string } } };
  bidId: string;
  bid?: Bid & { buyer?: { id: string; name: string; trustScore: number } };
  rounds: Array<Record<string, unknown>>;
  finalOutcome: NegotiationOutcome;
  startedAt: string;
  endedAt: string | null;
}

// --- Notifications ---
// Mirrors the Notification model (server prisma schema). `type` is one of
// NEW_BID, BID_ACCEPTED, BID_REJECTED, BID_COUNTERED, NEGOTIATION_DONE,
// AUCTION_WON, DELIVERY_UPDATE, PAYMENT_RELEASED, SHIPMENT_BOOKED, SHIPMENT_UPDATE.
export interface AppNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  data?: Record<string, unknown> | null;
  createdAt: string;
}

// --- Live auctions ---
export interface AuctionBid {
  userId: string;
  userName: string;
  price: number;
  timestamp: string;
}

export interface Auction {
  listingId: string;
  cropName: string;
  unit: Unit;
  currency: string;
  startPrice: number;
  currentPrice: number;
  currentWinner: string | null; // winner display name
  bidCount: number;
  participantCount: number;
  bids: AuctionBid[];
  endsAt: string;
  farmerId: string;
}

// -----------------------------------------------------------------------------
// Wallet — prepaid credits
// -----------------------------------------------------------------------------
// 1 credit is 1 rupee. No exchange rate, no bonus, no expiry: see
// server/src/services/wallet.service for why inventing one would be a pricing
// decision made in the wrong place.

/** The exact spot of a door (lib/doorSpot). */
export interface Spot { lat: number; lng: number }

/** A saved delivery address. See server/prisma Address for why `line` is free text. */
export interface Address {
  id: string;
  label: string;
  line: string;
  city: string;
  phone: string | null;
  landmark: string | null;
  /** Exactly one of a shopper's addresses is true. The server holds that. */
  isDefault: boolean;
  /** Its exact spot, both or neither. Absent from an older server. */
  lat?: number | null;
  lng?: number | null;
  createdAt: string;
}

export interface AddressInput {
  label: string;
  line: string;
  city: string;
  phone?: string | null;
  landmark?: string | null;
  isDefault?: boolean;
  /** Null removes it. Left out, the server keeps it only if the line is the same. */
  spot?: Spot | null;
}

export type SellerType = 'FARMER' | 'LOCAL_SHOP' | 'WHOLESALER';

/**
 * A city CropBid delivers to homes in, with the circle a phone has to be in and
 * the PIN codes the round goes to (lib/deliveryArea). Optional, because an
 * older server sends the names alone.
 */
export interface RetailCity {
  city: string;
  state: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  /** Kept by an admin (Admin → Delivery areas). */
  pins?: string[];
}

/**
 * One seller as it appears in the city's shop list.
 *
 * Only sellers HOLDING LIVE RETAIL STOCK come back from /browse/shops, so a
 * shop that has onboarded but listed nothing does not appear, and one that
 * sells out drops off on its own. That is the behaviour rather than a filter
 * the app has to remember to apply.
 *
 * `fromPricePerKg` is the cheapest thing on the shelf, already normalised to
 * kilograms by the server. It is a "from" price, so a card must label it as
 * one: shown bare it reads as the price of whatever is pictured.
 */
export interface RetailShop {
  id: string;
  name: string;
  sellerType: SellerType;
  shopType: string | null;
  city: string;
  state: string;
  verified: boolean;
  trustScore: number;
  itemCount: number;
  crops: string[];
  organicCount: number;
  currency: string;
  fromPricePerKg: number | null;
  image: string | null;
  lastRestockedAt: string;
}

/** The header of a shop page: who they are, not what they sell. */
export interface RetailShopHeader {
  id: string;
  name: string;
  sellerType: SellerType;
  shopType: string | null;
  city: string;
  state: string;
  verified: boolean;
  trustScore: number;
  organicCertified: boolean;
  certificationBody: string | null;
  itemCount: number;
}

export interface RetailShopDetail {
  shop: RetailShopHeader;
  listings: Listing[];
}

export type WalletEntryType = 'TOPUP' | 'SPEND' | 'REFUND' | 'ADJUSTMENT';

export interface Wallet {
  balance: number;
  currency: string;
  /**
   * Whether credits can pay for an order yet.
   *
   * Served by the API rather than hardcoded here, so the day checkout learns to
   * spend credits the app stops saying otherwise without a release. False
   * today: `spend()` exists on the server and nothing calls it.
   */
  canSpend: boolean;
  /** False while the payment gateway is not connected. Absent from older servers, which is not a no. */
  canTopUp?: boolean;
  limits: { min: number; max: number };
}

/** One movement of credits. Signed: positive adds, negative removes. */
export interface WalletEntry {
  id: string;
  type: WalletEntryType;
  amount: number;
  /** The running total straight after this entry, so a statement row is readable on its own. */
  balanceAfter: number;
  note: string | null;
  createdAt: string;
}

export interface WalletTopupOrder {
  orderId: string;
  amount: number;
  currency: string;
  keyId: string;
}

export interface ExportOptions {
  ports: Array<{ code: string; name: string; city: string; state: string }>;
  docs: Array<{ code: string; label: string }>;
  moisture: { min: number; max: number };
}

// Supply contracts (server: services/supplyContract.service). One price, a
// large total, delivered in batches; each batch becomes an ordinary deal.
export type SupplyContractStatus = 'PROPOSED' | 'ACTIVE' | 'COMPLETED' | 'DECLINED' | 'CANCELLED';

export interface SupplyContractBatch {
  id: string;
  quantity: number;
  createdAt: string;
  transactions: Array<{ id: string; totalAmount: number; paymentStatus: PaymentStatus; deliveryStatus: DeliveryStatus }>;
}

export interface SupplyContract {
  id: string;
  buyerId: string;
  farmerId: string;
  buyer?: { id: string; name: string; buyerProfile?: { companyName?: string | null; companyType?: string | null } | null };
  farmer?: { id: string; name: string; trustScore: number; farmerProfile?: { state?: string | null; businessName?: string | null } | null };
  cropName: string;
  cropVariety: string | null;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnit: number;
  currency: string;
  totalQuantity: number;
  batchQuantity: number;
  everyDays: number;
  startsAt: string;
  message: string | null;
  status: SupplyContractStatus;
  scheduledQuantity: number;
  nextBatchAt: string | null;
  endedBy: string | null;
  batches: SupplyContractBatch[];
  createdAt: string;
}

export interface ProposeContractInput {
  listingId: string;
  totalQuantity: number;
  batchQuantity: number;
  everyDays: number;
  pricePerUnit: number;
  startsAt?: string | null;
  message?: string | null;
}
