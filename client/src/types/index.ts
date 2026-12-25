// =============================================================================
// TypeScript Types — Mirrors the Prisma schema
// =============================================================================
// These types define the shape of data flowing between client and server.
// They match the Prisma models but only include fields the client sees
// (no password, no refreshToken).
// =============================================================================

// --- Enums ---
// CONSUMER is the retail tier: a household buying a kilo, not a company buying a
// lot. They instant-buy at a listing's fixed retail price and never bid,
// negotiate, or hold a company profile. See Role in prisma/schema.prisma.
export type Role = 'FARMER' | 'BUYER' | 'CONSUMER' | 'ADMIN';
export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP';
export type Language = 'EN' | 'HI' | 'MR';
export type Unit = 'KG' | 'QUINTAL' | 'TONNE';
export type QualityGrade = 'A' | 'B' | 'C';
export type ListingStatus = 'ACTIVE' | 'IN_AUCTION' | 'SOLD' | 'EXPIRED';
export type CompanyType = 'PROCESSOR' | 'FMCG' | 'RESTAURANT' | 'EXPORTER' | 'RETAILER' | 'WHOLESALER' | 'SMALL_BUSINESS';
// Which kind of seller a partner is — drives the fulfilment tier and which
// application fields they must provide. Lives on FarmerProfile (the seller
// profile; the model name is legacy).
export type SellerType = 'FARMER' | 'LOCAL_SHOP' | 'WHOLESALER';
// Partner application lifecycle. Dashboards stay locked until APPROVED —
// ProtectedRoute routes everything else to /partner/status.
export type PartnerStatus = 'SUBMITTED' | 'UNDER_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
export type AgentType = 'FARMER_AGENT' | 'BUYER_AGENT';
export type NegotiationStyle = 'AGGRESSIVE' | 'BALANCED' | 'CONSERVATIVE';
export type BidStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'COUNTERED' | 'EXPIRED';
// CANCELLED: called off before dispatch, so no money ever moved. A paid order
// that is called off goes to REFUNDED instead.
export type PaymentStatus = 'AWAITING_PAYMENT' | 'ESCROW' | 'RELEASED' | 'REFUNDED' | 'CANCELLED';
export type DeliveryStatus = 'PENDING' | 'IN_TRANSIT' | 'DELIVERED' | 'CONFIRMED' | 'CANCELLED';
export type NegotiationOutcome = 'DEAL' | 'NO_DEAL' | 'IN_PROGRESS';
export type RequirementStatus = 'OPEN' | 'FULFILLED' | 'CLOSED' | 'EXPIRED';
// PENDING waits on the buyer; COUNTERED waits on the seller, who accepts the
// buyer's price (buyerCounterPrice) or sends a new one.
export type RequirementOfferStatus = 'PENDING' | 'COUNTERED' | 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN' | 'EXPIRED';
export type RequirementOfferKind = 'INSTANT' | 'COUNTER';

// --- Models ---
export interface User {
  id: string;
  name: string;
  email: string | null; // optional — phone is the primary contact
  role: Role;
  phone: string | null;
  location: string | null;
  country: string;
  currency: Currency;
  language: Language;
  avatar: string | null;
  trustScore: number;
  /** Set when support reset this account's password and the user has not
   *  chosen their own yet. Everything but the change itself is refused by the
   *  server until they do, so the client routes on it rather than letting
   *  screens load into a wall of 403s. */
  mustChangePassword?: boolean;
  /** Google signs this account in. Such an account has no phone until it
   *  gives one, and PhoneRequired asks for it. */
  googleLinked?: boolean;
  /** False for an account made with Google or a phone code that has not set
   *  a password yet. Absent from an older server. */
  hasPassword?: boolean;
  createdAt: string;
  updatedAt: string;
  farmerProfile?: FarmerProfile | null;
  buyerProfile?: BuyerProfile | null;
}

export interface FarmerProfile {
  id: string;
  userId: string;
  sellerType: SellerType;
  status: PartnerStatus;
  statusNote: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  // A shop or wholesaler has no acreage — null for those seller types.
  farmSizeAcres: number | null;
  cropsGrown: string[];
  businessName: string | null;
  shopType: string | null;
  address: string | null;
  fssaiLicense: string | null;
  gstin: string | null;
  // Required on applications since 2026-10-07; null on older ones.
  pan: string | null;
  // A farm's AgriStack Farmer ID, optional (2026-10-25).
  farmerId: string | null;
  minOrderValue: number | null;
  leadTimeDays: number | null;
  country: string;
  state: string;
  fpoName: string | null;
  apmcLicense: string | null;
  organicCertified: boolean;
  certificationBody: string | null;
  /**
   * Where this seller is paid. MASKED whenever it reaches a client: the
   * account number is dots and its last four digits, the UPI id is dots and
   * its provider. Only an admin, through its own audited endpoint, ever sees
   * the real values. See server/src/services/payoutDetails.ts.
   */
  payoutUpiId: string | null;
  payoutAccountName: string | null;
  payoutAccountNumber: string | null;
  payoutIfsc: string | null;
  hasPayoutDetails?: boolean;
  bankDetails: any;
  verified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BuyerProfile {
  id: string;
  userId: string;
  companyName: string;
  companyType: CompanyType;
  status: PartnerStatus;
  statusNote: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  outletCount: number | null;
  country: string;
  // The GSTIN. Named before the product was India-only.
  taxId: string | null;
  // Required on applications since 2026-10-07; null on older ones.
  pan: string | null;
  // Required of RESTAURANT, PROCESSOR and FMCG buyers.
  fssaiLicense: string | null;
  // Required of an EXPORTER.
  iecCode: string | null;
  annualProcurementVolume: string | null;
  verified: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * What makes a listing one of CropBid's own Fresh items (utils/fresh). Sent by
 * the server, so the website holds no copy of the list.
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
  farmer?: FarmerProfile & { user?: User };
  /** Set only on CropBid's own Fresh items. */
  fresh?: FreshInfo | null;
  cropName: string;
  cropVariety: string | null;
  quantity: number;
  // Stock left for direct sale — decremented on every consumer purchase. Equals
  // `quantity` on a listing that has never had a retail sale.
  remainingQuantity: number;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnitMin: number;
  pricePerUnitMax: number;
  currency: Currency;
  // The retail channel, running alongside bidding. When directSaleEnabled is on,
  // a CONSUMER can instant-buy any quantity up to remainingQuantity at
  // retailPricePerUnit — no bid, no negotiation.
  directSaleEnabled: boolean;
  retailPricePerUnit: number | null;
  /** Who pays for delivery on a trade deal off this lot: the seller's opening terms (utils/freight). */
  freightPaidBy?: PaidBy;
  harvestDate: string | null;
  expiryDate: string | null;
  description: string | null;
  // Stored machine translations of `description`, written server-side after
  // the listing is saved. Any may be null — read them via
  // utils/localized.ts, which falls back to `description`.
  descriptionEn?: string | null;
  descriptionHi?: string | null;
  descriptionMr?: string | null;
  descriptionLang?: Language | null;
  images: string[];
  labReportUrl: string | null;
  organic: boolean;
  location: string;
  country: string;
  state: string;
  status: ListingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AgentConfig {
  id: string;
  userId: string;
  agentType: AgentType;
  autoNegotiate: boolean;
  active: boolean;
  minPrice: number | null;
  maxPrice: number | null;
  preferredCrops: string[];
  qualityRequirements: any;
  maxDistanceKm: number | null;
  autoAcceptThreshold: number | null;
  negotiationStyle: NegotiationStyle;
  createdAt: string;
  updatedAt: string;
}

export interface Bid {
  id: string;
  listingId: string;
  listing?: Listing;
  buyerId: string;
  buyer?: User;
  bidPricePerUnit: number;
  totalAmount: number;
  quantity: number;
  currency: Currency;
  message: string | null;
  // Order fulfilment details — where to deliver and whom to call. Both arrive
  // null on the seller's side until the buyer's payment is captured; read
  // `contactReleased` rather than inferring "missing" from the nulls.
  deliveryAddress?: string | null;
  contactPhone?: string | null;
  // false while the deal is still AWAITING_PAYMENT — the contact exists, the
  // platform is just holding it back. See server/src/services/contactVisibility.ts.
  contactReleased?: boolean;
  paymentTerms?: string | null;
  deliveryTerms?: string | null;
  /** Who pays for delivery if this bid is accepted. Accepting it accepts these terms. */
  freightPaidBy?: PaidBy;
  isAgentBid: boolean;
  status: BidStatus;
  counterPrice: number | null;
  createdAt: string;
  expiresAt: string | null;
}

// --- Buyer Requirements (the reverse marketplace) ---
// A buyer posts demand; farmers either fill it at the posted price (an INSTANT
// offer, which closes the deal immediately) or counter with their own price (a
// COUNTER offer the buyer accepts or rejects).

// The counterparty-safe buyer shape the API returns on requirements — company
// details only, never taxId, procurement volume, phone or email.
export interface RequirementBuyer {
  id: string;
  name: string;
  trustScore: number;
  avatar: string | null;
  buyerProfile?: Pick<BuyerProfile, 'companyName' | 'companyType' | 'country' | 'verified'> | null;
}

// The counterparty-safe farmer shape on offers. Rooted at User, not
// FarmerProfile, because RequirementOffer.farmerId targets User.
export interface RequirementOfferFarmer {
  id: string;
  name: string;
  trustScore: number;
  avatar: string | null;
  farmerProfile?: Pick<
    FarmerProfile,
    'state' | 'country' | 'organicCertified' | 'certificationBody' | 'verified'
  > | null;
}

export interface BuyerRequirement {
  id: string;
  buyerId: string;
  buyer?: RequirementBuyer;
  cropName: string;
  cropVariety: string | null;
  quantity: number;
  remainingQuantity: number;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnit: number;
  currency: Currency;
  deliveryLocation: string;
  deliveryState: string;
  deliveryCountry: string;
  neededBy: string | null;
  description: string | null;
  // See the matching block on Listing.
  descriptionEn?: string | null;
  descriptionHi?: string | null;
  descriptionMr?: string | null;
  descriptionLang?: Language | null;
  organic: boolean;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  status: RequirementStatus;
  createdAt: string;
  updatedAt: string;
  offers?: RequirementOffer[];
  // On the feed this counts ALL offers; on /my it counts only PENDING ones,
  // because that's the number the buyer needs to act on.
  _count?: { offers: number };
  /** A restaurant's request: offers only, never filled at the posted price. */
  negotiateOnly?: boolean;
  /** Repeats every N days; nextRepeatAt is when. */
  repeatEveryDays?: number | null;
  nextRepeatAt?: string | null;
  /** A restock list: items posted together share listId. */
  listId?: string | null;
  listName?: string | null;
  /** An export request delivers to a port. */
  forExport?: boolean;
  exportPort?: string | null;
  /** What the exporter asked the seller to meet (server/src/utils/exportSpec). */
  maxMoisturePct?: number | null;
  packing?: string | null;
  requiredDocs?: string[];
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
  currency: Currency;
  message: string | null;
  /** The buyer's price back while COUNTERED. */
  buyerCounterPrice?: number | null;
  status: RequirementOfferStatus;
  listingId: string | null;
  bidId: string | null;
  // Present once the offer becomes a deal — the route to the transaction.
  bid?: {
    id: string;
    transaction?: {
      id: string;
      paymentStatus: PaymentStatus;
      deliveryStatus: DeliveryStatus;
    } | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  respondedAt: string | null;
}

export interface Transaction {
  id: string;
  listingId: string;
  listing?: Listing;
  bidId: string;
  bid?: Bid;
  farmerId: string;
  farmer?: User;
  buyerId: string;
  buyer?: User;
  finalPricePerUnit: number;
  totalAmount: number;
  currency: Currency;
  platformFeePercent: number;
  platformFeeAmount: number;
  paymentStatus: PaymentStatus;
  deliveryStatus: DeliveryStatus;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  // Present when /transactions is asked to include shipment state (Deliveries page)
  shipment?: Shipment | null;
  // false while the seller is looking at a deal the buyer hasn't paid for yet:
  // buyer.phone and bid.contactPhone/deliveryAddress all come back null. True
  // for the buyer's own rows and for admins.
  contactReleased?: boolean;
  // Retail only: the shop order this lot was bought in, which is what the
  // shopper pays for (every lot from one shop, plus its delivery fee). Null
  // for trade deals and for retail orders placed before shop orders existed.
  retailOrder?: RetailOrderSummary | null;
  /** The door of a household order, for admins only. */
  deliverySpot?: { lat: number; lng: number } | null;
  /** Delivery terms as accepted, and the quote ops send when the buyer pays part of it. */
  freightPaidBy?: PaidBy;
  freightQuote?: number | null;
  /** Worked out on the server so every screen agrees about a split. */
  freight?: FreightSummary;
  createdAt: string;
}

export interface FreightSummary {
  paidBy: PaidBy;
  /** The quote, or the booked cost on a seller-pays deal. Null until priced. */
  amount: number | null;
  buyerShare: number | null;
  sellerShare: number | null;
  /** The buyer owes a share that ops have not quoted yet, so they cannot pay. */
  awaitingQuote: boolean;
  /** Goods plus the buyer's share. Null while the buyer's share is unknown. */
  buyerPays: number | null;
  /** Goods minus the 2% fee minus the seller's share. Null until delivery is priced. */
  sellerReceives: number | null;
}

export interface RetailOrderSummary {
  id: string;
  /** The shop's lots together, before delivery. */
  itemsTotal: number;
  /** Charged once per shop order under the free-delivery threshold. Kept by CropBid. */
  deliveryFee: number;
  /** Flat, once per shop order. Kept by CropBid. 0 on orders from before 2026-11-22. */
  handlingFee?: number;
  /** itemsTotal + deliveryFee + handlingFee: the one amount the shopper pays. */
  totalAmount: number;
  currency: Currency;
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

/** What POST /retail-orders answers with. */
export interface RetailOrder {
  id: string;
  itemsTotal: number;
  deliveryFee: number;
  handlingFee?: number;
  totalAmount: number;
  currency: Currency;
  transactions: { id: string; bidId: string; listingId: string; totalAmount: number }[];
}

/** GET /browse/retail-rules: the numbers the basket has to agree with the server on. */
export interface RetailRules {
  freeDeliveryFrom: number;
  deliveryFee: number;
  /** Per shop order, whatever it comes to. Absent from servers before 2026-11-22, which charge none. */
  handlingFee?: number;
  currency: string;
}

export interface NegotiationRound {
  round: number;
  from: 'farmer_agent' | 'buyer_agent';
  action: 'accept' | 'reject' | 'counter';
  price: number;
  reasoning: string;
}

export interface Negotiation {
  id: string;
  listingId: string;
  listing?: Listing;
  bidId: string;
  bid?: Bid;
  farmerAgentId: string;
  buyerAgentId: string;
  rounds: NegotiationRound[];
  finalOutcome: NegotiationOutcome;
  startedAt: string;
  endedAt: string | null;
}

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  data: any;
  createdAt: string;
}

// --- Logistics ---
export type LogisticsType = 'TRUCKING' | 'COLD_CHAIN' | 'LOCAL' | 'FREIGHT' | 'EXPORT';
export type ShipmentStatus = 'PENDING_PICKUP' | 'PICKED_UP' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'FAILED';
export type PaidBy = 'BUYER' | 'FARMER' | 'SPLIT';

export interface LogisticsPartner {
  id: string;
  name: string;
  type: LogisticsType;
  coverageRegions: string[];
  coverageCountries: string[];
  vehicleTypes: string[];
  minQuantityKg: number;
  maxQuantityKg: number;
  costPerKmPerKg: number;
  avgDeliveryDays: number;
  rating: number;
  contactEmail: string;
  contactPhone: string;
  apiEndpoint: string | null;
  commissionPercent: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TrackingUpdate {
  timestamp: string;
  location: string;
  status: string;
  note: string;
}

export interface Shipment {
  id: string;
  transactionId: string;
  transaction?: Transaction;
  logisticsPartnerId: string;
  logisticsPartner?: LogisticsPartner;
  pickupLocation: string | null; // null for the buyer: the seller's end
  pickupDate: string;
  deliveryLocation: string | null; // null for the seller: the buyer's end
  estimatedDeliveryDate: string;
  actualDeliveryDate: string | null;
  vehicleType: string;
  vehicleNumber: string | null;
  driverName: string | null;
  driverPhone: string | null;
  distanceKm: number;
  totalWeightKg: number;
  transportCost: number;
  platformCommission: number;
  currency: Currency;
  paidBy: PaidBy;
  splitPercentBuyer: number | null;
  status: ShipmentStatus;
  trackingUpdates: TrackingUpdate[];
  proofOfDelivery: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransportQuote {
  partner: LogisticsPartner;
  transportCost: number;
  platformCommission: number;
  totalCost: number;
  estimatedDays: number;
}

// --- API Response types ---
export interface AuthResponse {
  user: User;
  accessToken: string;
}

export interface ApiError {
  error: true;
  message: string;
  statusCode: number;
}

// A seller as the consumer storefront sees them: the counter a shopper picks
// before they pick produce. Shape mirrors listRetailShops() in browse.service.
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
  /** Cheapest per-kilo price on the shelf. Null when nothing is retail-priced. */
  fromPricePerKg: number | null;
  image: string | null;
  lastRestockedAt: string;
}
