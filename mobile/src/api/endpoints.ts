// Typed wrappers around the API endpoints the app uses.
import api, { setAccessToken, setRefreshToken, WITH_SESSION } from './client';
import type {
  FreightPayer,
  ExportOptions, ProposeContractInput, SupplyContract,
  Address,
  AddressInput,
  Spot,
  AgentConfig,
  AppNotification,
  Auction,
  Bid,
  BuyerRequirement,
  DeliveryStatus,
  Listing,
  Negotiation,
  Paginated,
  QualityGrade,
  RequirementFilterOptions,
  RequirementOffer,
  RetailOrder,
  RetailRules,
  RetailCity,
  RetailShop,
  RetailShopDetail,
  SellerType,
  Transaction,
  TransactionStats,
  Unit,
  User,
  Wallet,
  WalletEntry,
  WalletTopupOrder,
} from './types';

// --- Auth ---
interface AuthResult {
  user: User;
  accessToken: string;
  refreshToken?: string;
}

// `identifier` is the user's phone number (primary) or email — the server
// matches either column.
// AN ACCOUNT SUPPORT HAS RESET IS NOT LET INTO THIS APP. The temporary
// password signs in and nothing else: the server refuses every request but the
// password change itself (CLAUDE.md §4), and this app has no screen for that
// change, so letting the session stand would drop somebody into a wall of
// refusals with nothing to do about any of them. They are told where to go
// instead.
//
// Called from every path that accepts a session, not just the password login:
// the launch refresh restores one too, and review caught that it did so
// straight past this. New session paths call it as well.
export function refuseResetSession(user: User): void {
  if (!user.mustChangePassword) return;
  setAccessToken(null);
  throw new Error(
    'CropBid support reset this password. Open cropbid.in and sign in there to choose a new one, then come back.',
  );
}

// Only one sign-in runs at a time (AuthContext), so one that hangs would hold
// up the next. This ends it, and the person can try again.
const SIGN_IN_REQUEST = {
  timeout: 30_000,
  timeoutErrorMessage: 'This is taking too long. Check your connection and try again.',
};

export async function login(identifier: string, password: string): Promise<User> {
  const { data } = await api.post<AuthResult>('/auth/login', { identifier, password }, SIGN_IN_REQUEST);

  refuseResetSession(data.user);

  setAccessToken(data.accessToken);
  if (data.refreshToken) await setRefreshToken(data.refreshToken);
  return data.user;
}

/**
 * Sign in, link or sign up with Google's ID token. `consent` is the sign-up
 * tickbox: the server asks for it (CONSENT_REQUIRED) only when the token would
 * make a new account.
 */
export async function loginWithGoogle(
  credential: string,
  consent: boolean,
): Promise<{ user: User; passwordRemoved: boolean }> {
  const { data } = await api.post<AuthResult & { passwordRemoved?: boolean }>(
    '/auth/google',
    { credential, consent },
    SIGN_IN_REQUEST,
  );

  refuseResetSession(data.user);

  setAccessToken(data.accessToken);
  if (data.refreshToken) await setRefreshToken(data.refreshToken);
  return { user: data.user, passwordRemoved: Boolean(data.passwordRemoved) };
}

export interface SignupInput {
  name: string;
  // The phone is required and the email optional (decided 2026-11-03); either
  // one signs in. No role: the server makes every new account a shopper.
  phone: string;
  email?: string;
  password: string;
  country?: string;
  currency?: 'INR' | 'USD' | 'EUR' | 'GBP';
  /** "I am 18 or older and agree to the Terms and Privacy Policy". The server records when. */
  consent: boolean;
}

// A buyer signup parked pending email verification. No account exists yet —
// pendingId identifies the parked details, not a user.
export interface PendingSignup {
  pendingId: string;
  email: string;
  expiresAt: string;
}

// Signup ends one of two ways depending on role, so callers must branch:
//   FARMER / CONSUMER → 201, signed in on the spot (same payload as login, plus
//                       the refresh token in the body for X-Client: mobile).
//   BUYER             → 202, no tokens. The account does not exist until the
//                       emailed code is returned to verifySignupOtp.
export type SignupResult =
  | { status: 'created'; user: User }
  | { status: 'verification-required'; pending: PendingSignup };

export async function signup(input: SignupInput): Promise<SignupResult> {
  const { data, status } = await api.post<AuthResult & { pendingSignup?: PendingSignup }>(
    '/auth/signup',
    input,
    SIGN_IN_REQUEST,
  );

  if (status === 202 && data.pendingSignup) {
    return { status: 'verification-required', pending: data.pendingSignup };
  }

  setAccessToken(data.accessToken);
  if (data.refreshToken) await setRefreshToken(data.refreshToken);
  return { status: 'created', user: data.user };
}

// Buyer signup, step 2. The account is created by this call, so this is where a
// buyer's session begins.
export async function verifySignupOtp(pendingId: string, code: string): Promise<User> {
  const { data } = await api.post<AuthResult>('/auth/signup/verify', { pendingId, code }, SIGN_IN_REQUEST);
  setAccessToken(data.accessToken);
  if (data.refreshToken) await setRefreshToken(data.refreshToken);
  return data.user;
}

// Asks for a fresh code. The previous one stops working immediately.
export async function resendSignupOtp(pendingId: string): Promise<PendingSignup> {
  const { data } = await api.post<{ pendingSignup: PendingSignup }>(
    '/auth/signup/resend',
    { pendingId },
  );
  return data.pendingSignup;
}

// Asks for a single-use reset link, emailed to the address given. The endpoint
// is deliberately enumeration-safe — it answers the same way whether or not an
// account exists — so the screen must show the same confirmation either way.
// The link itself opens the web reset page; there is no in-app reset step.
export async function forgotPassword(email: string): Promise<void> {
  await api.post('/auth/forgot-password', { email });
}

export async function fetchMe(): Promise<User> {
  const { data } = await api.get<{ user: User }>('/auth/me');
  return data.user;
}

// Fills an empty phone on the signed-in account (POST /auth/me/phone). The
// server refuses to replace a number already on file, and a number another
// account holds in any form.
export async function addPhone(phone: string): Promise<User> {
  const { data } = await api.post<{ user: User }>('/auth/me/phone', { phone });
  return data.user;
}

// Farmer edits their account + farm details. Every field is optional; only the
// keys sent are updated server-side. Returns the same shape as fetchMe().
export interface UpdateFarmerProfileInput {
  name?: string;
  phone?: string | null;
  location?: string | null;
  farmSizeAcres?: number;
  cropsGrown?: string[];
  state?: string;
  // Sent only when the seller typed something: see PayoutFields for why these
  // boxes start empty and why sending back what /auth/me returned would be
  // sending back a mask.
  payoutUpiId?: string;
  payoutAccountName?: string;
  payoutAccountNumber?: string;
  payoutIfsc?: string;
}

// A shopper's delivery city. Same endpoint as the profile update, but this is
// the one field a CONSUMER account has to set, so it gets its own call.
export async function updateLocation(location: string): Promise<User> {
  const { data } = await api.patch<{ user: User }>('/auth/me', { location });
  return data.user;
}

export async function updateFarmerProfile(input: UpdateFarmerProfileInput): Promise<User> {
  const { data } = await api.patch<{ user: User }>('/auth/me', input);
  return data.user;
}

// Profile photo — multipart field "avatar". Returns the fresh user.
export async function uploadAvatar(form: FormData): Promise<User> {
  const { data } = await api.post<{ user: User }>('/auth/me/avatar', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.user;
}

export async function logout(): Promise<void> {
  try {
    await api.post('/auth/logout');
  } finally {
    setAccessToken(null);
    await setRefreshToken(null);
  }
}

// Permanently delete the caller's account. The current password rides in the
// body as confirmation — the server refuses without it.
export async function deleteAccount(password: string): Promise<void> {
  await api.delete('/auth/me', { data: { password } });
}

// --- Onboarding (creates the role profile required to use the app) ---
/**
 * A SELLER application, whichever of the three kinds it is.
 *
 * Mirrors `sellerApplicationSchema` on the server. Almost everything is
 * optional because the required set depends on `sellerType`, and that rule
 * lives server-side in `validateSellerApplication` rather than being restated
 * here where it could drift: a farm needs acreage and crops, a shop needs an
 * address and an FSSAI licence, a wholesaler needs a GSTIN.
 *
 * `sellerType` itself is optional only for backwards compatibility with callers
 * written before there were three kinds; omitting it files the application as a
 * FARMER, which is what the column defaults to.
 */
export interface FarmerOnboardingInput {
  sellerType?: SellerType;
  state: string;
  organicCertified?: boolean;
  // Farm
  farmSizeAcres?: number;
  cropsGrown?: string[];
  fpoName?: string;
  apmcLicense?: string;
  // AgriStack Farmer ID, optional; the server checks it is 11 to 14 digits.
  farmerId?: string;
  // Local shop and wholesaler
  businessName?: string;
  shopType?: string;
  address?: string;
  fssaiLicense?: string;
  gstin?: string;
  // Every kind of seller, required since 2026-10-07. The server checks its
  // shape, and that it is the PAN inside the GSTIN when both are given.
  pan?: string;
  // Where the money goes. Optional: an application is not held up for a blank
  // one, and the seller is asked again the first time a buyer actually pays.
  // Sent only when typed, so a resubmission does not clear what is on file.
  payoutUpiId?: string;
  payoutAccountName?: string;
  payoutAccountNumber?: string;
  payoutIfsc?: string;
}

export interface BuyerOnboardingInput {
  companyName: string;
  // All seven the server accepts. It used to list five, which is why
  // WHOLESALER and SMALL_BUSINESS could not be selected in the app at all.
  companyType:
    | 'RESTAURANT' | 'SMALL_BUSINESS' | 'WHOLESALER'
    | 'PROCESSOR' | 'FMCG' | 'EXPORTER' | 'RETAILER';
  /** The GSTIN, optional. */
  taxId?: string;
  /** Required of every business buyer since 2026-10-07. */
  pan?: string;
  /** Required of RESTAURANT, PROCESSOR and FMCG (BUYER_NEEDS_FSSAI). */
  fssaiLicense?: string;
  /** Required of an EXPORTER. */
  iecCode?: string;
  annualProcurementVolume?: string;
}

// Buyers who cook, process or pack food, and so hold an FSSAI licence. The
// server holds the same list (auth.service NEEDS_FSSAI) and refuses without it.
export const BUYER_NEEDS_FSSAI: BuyerOnboardingInput['companyType'][] = ['RESTAURANT', 'PROCESSOR', 'FMCG'];

export async function farmerOnboarding(input: FarmerOnboardingInput): Promise<void> {
  await api.post('/auth/onboarding/farmer', input);
}

export async function buyerOnboarding(input: BuyerOnboardingInput): Promise<void> {
  await api.post('/auth/onboarding/buyer', input);
}

// --- Browse / listings ---
export async function browse(params?: {
  search?: string;
  crop?: string; // exact crop-name match (case-insensitive), unlike fuzzy `search`
  page?: number;
  directSale?: boolean;
  // City, matched exactly. Retail orders are small enough that a farm outside
  // the shopper's own city can never deliver them — see browse.service.
  location?: string;
  // The trade filters (an exporter's export-ready lots): grade, organic, and
  // the smallest lot in quintals whatever unit each lot is listed in.
  quality?: 'A' | 'B' | 'C';
  organic?: boolean;
  minQuintals?: number;
  // Leave this account's own lots out of the page and the total.
  excludeSellerUserId?: string;
  // Leave out CropBid's own Fresh items, which the shelf reads from freshShelf.
  excludeFresh?: boolean;
  limit?: number;
}): Promise<Paginated<Listing>> {
  const { data } = await api.get<Paginated<Listing>>('/browse', { params });
  return data;
}

/** CropBid's own Fresh items on sale in a city, in the order to show them. */
export async function freshShelf(city: string): Promise<Listing[]> {
  const { data } = await api.get<{ sections: { listings: Listing[] }[] }>('/browse/fresh', { params: { city } });
  return data.sections.flatMap((s) => s.listings);
}

// The cities CropBid delivers to homes in. Public.
export async function retailCities(signal?: AbortSignal): Promise<RetailCity[]> {
  const { data } = await api.get<RetailCity[]>('/browse/cities', { signal });
  return data ?? [];
}

/**
 * The storefront's own rules: free delivery from ₹200 of one shop's items, ₹30
 * below that.
 *
 * FETCHED, not hardcoded. The server works out the fee on every order
 * (retailOrder.service `RETAIL_DELIVERY`), and a second copy of those numbers
 * in the app is a copy that eventually disagrees with it. When it does, the
 * shopper is charged a fee the basket never showed them.
 */
export async function retailRules(): Promise<RetailRules> {
  const { data } = await api.get<RetailRules>('/browse/retail-rules');
  return data;
}

/**
 * The sellers with stock on the shelf in `city`.
 *
 * Returns BOTH local shops and farms; the caller splits them. Only sellers
 * holding live retail stock come back, so a newly onboarded shop appears the
 * moment it lists something and drops off when it sells out.
 */
export async function retailShops(city: string): Promise<RetailShop[]> {
  const { data } = await api.get<{ shops: RetailShop[] }>('/browse/shops', { params: { city } });
  return data.shops ?? [];
}

/**
 * One shop and its whole shelf.
 *
 * The city is required by the server and has no "skip the check" value: a shop
 * opened without one is a shop that may not deliver to the shopper.
 */
export async function retailShop(id: string, city: string): Promise<RetailShopDetail> {
  const { data } = await api.get<RetailShopDetail>(`/browse/shops/${id}`, { params: { city } });
  return data;
}

export async function fetchListing(id: string): Promise<Listing> {
  const { data } = await api.get<Listing>(`/listings/${id}`);
  return data;
}

// --- Farmer listings (own) ---
export async function myListings(): Promise<Paginated<Listing>> {
  const { data } = await api.get<Paginated<Listing>>('/listings/my');
  return data;
}

// Create with optional photos — sent as multipart/form-data (see listing.routes.ts).
export async function createListing(form: FormData): Promise<Listing> {
  const { data } = await api.post<Listing>('/listings', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

// Edit is a JSON body (photos are managed separately via the create/image routes).
export async function updateListing(
  id: string,
  body: Record<string, unknown>,
): Promise<Listing> {
  const { data } = await api.put<Listing>(`/listings/${id}`, body);
  return data;
}

export async function deleteListing(id: string): Promise<void> {
  await api.delete(`/listings/${id}`);
}

// --- Bids ---
export async function placeBid(input: {
  listingId: string;
  bidPricePerUnit: number;
  quantity: number;
  message?: string;
  deliveryAddress?: string;
  contactPhone?: string;
  /** Who pays for delivery if accepted. Omitted means the lot's own terms. */
  freightPaidBy?: FreightPayer;
}): Promise<Bid> {
  const { data } = await api.post<Bid>('/bids', input);
  return data;
}

/** Change the price of a bid that is still open. Puts it back to PENDING. */
export async function updateBid(id: string, bidPricePerUnit: number, freightPaidBy?: FreightPayer): Promise<Bid> {
  const { data } = await api.put<Bid>(`/bids/${id}/update`, { bidPricePerUnit, ...(freightPaidBy && { freightPaidBy }) });
  return data;
}

/** Take back a bid that has not been accepted. */
export async function withdrawBid(id: string): Promise<void> {
  await api.delete(`/bids/${id}`);
}

export async function myBids(): Promise<Bid[]> {
  const { data } = await api.get<Bid[]>('/bids/my');
  return data;
}

export async function incomingBids(status?: string): Promise<Bid[]> {
  const { data } = await api.get<Bid[]>('/bids/incoming', {
    params: status ? { status } : undefined,
  });
  return data;
}

// --- Consumer direct purchase (instant-buy, no negotiation) ---
// deliveryAddress/contactPhone are optional: when omitted the server snapshots
// the consumer's profile phone/location onto the order for the seller.
//
// idempotencyKey identifies the ORDER being intended, not the request. Send the
// same one on every retry and a purchase that already went through comes back
// instead of happening twice; see lib/idempotency.ts.
/**
 * One shop's share of the basket, as one order with one delivery fee.
 *
 * `deliveryFee` is the fee the shopper was shown. If a re-price has moved the
 * shop across ₹200 since, the server refuses rather than charge a different
 * one. Every line carries its own purchase key, so a retry after a lost
 * response hands back the order that already exists.
 */
/**
 * Call off a shop order before the shop sends it. Allowed for the shopper who
 * placed it and for the shop itself, which must say why. It cancels the WHOLE
 * order, because it is one delivery with one fee.
 */
export async function cancelRetailOrder(id: string, reason?: string): Promise<RetailOrder> {
  const { data } = await api.post<RetailOrder>(`/retail-orders/${id}/cancel`, reason ? { reason } : {});
  return data;
}

export async function placeRetailOrder(input: {
  lines: {
    listingId: string;
    quantity: number;
    /**
     * The unit `quantity` is denominated in. Optional on the wire, but the
     * server only runs its unit-agreement guard when it is present, so
     * omitting it means a seller who re-denominates an active listing
     * mid-basket has the order silently rescaled instead of refused: a number
     * measured in kilograms read as quintals is a hundredfold order. Always
     * send it, and send the LIVE unit rather than the cart's snapshot.
     */
    unit?: Unit;
    idempotencyKey?: string;
  }[];
  deliveryAddress?: string;
  contactPhone?: string;
  /** The door, if it was saved at this address (lib/doorSpot). */
  spot?: Spot;
  deliveryFee?: number;
  /** The handling fee the shopper was shown. The server charges it only when sent. */
  handlingFee?: number;
}): Promise<RetailOrder> {
  const { data } = await api.post<RetailOrder>('/retail-orders', input);
  return data;
}

// --- Demand board (the reverse marketplace) ---------------------------------
// Buyers post what they need; farmers fill it at the posted price or counter
// with their own. The board is READ-ONLY for buyers — the fill and counter
// routes are FARMER-only on the server, so hiding those buttons is a courtesy,
// not the boundary. The server also strips a competitor buyer's identity from
// the rows it serves to another buyer, so a row with no `buyer` is normal.

export interface RequirementFeedParams {
  page?: number;
  limit?: number;
  search?: string;
  crop?: string;
  state?: string;
  quality?: QualityGrade;
  /** BuyerProfile.companyType — "restaurant chains only", and so on. */
  buyerType?: string;
  organic?: 'true' | 'false';
  priceMin?: number;
  priceMax?: number;
  sort?: 'createdAt' | 'pricePerUnit' | 'quantity' | 'neededBy';
}

export interface RequirementFeedPage {
  requirements: BuyerRequirement[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export async function requirementFeed(params: RequirementFeedParams = {}): Promise<RequirementFeedPage> {
  const { data } = await api.get<RequirementFeedPage>('/requirements/feed', {
    params: {
      ...params,
      // A deadline sorts soonest-first; everything else newest or highest
      // first. Same pairing the web board uses, so the two agree on what
      // "sorted by needed-by" means.
      ...(params.sort ? { order: params.sort === 'neededBy' ? 'asc' : 'desc' } : {}),
    },
  });
  return data;
}

// Which crops, states and buyer types the board actually holds right now — so
// the filter sheet offers only choices that can return a row.
export async function requirementFilters(): Promise<RequirementFilterOptions> {
  const { data } = await api.get<RequirementFilterOptions>('/requirements/filters');
  return data;
}

export async function fetchRequirement(id: string): Promise<BuyerRequirement> {
  const { data } = await api.get<BuyerRequirement>(`/requirements/${id}`);
  return data;
}

// --- Farmer actions on the board ---
// Fills at the buyer's posted price. This CLOSES the deal: the server mints an
// already-accepted bid and opens the transaction, so there is nothing for the
// buyer to approve afterwards.
export async function fillRequirement(
  id: string,
  input: { quantity: number; message?: string },
): Promise<RequirementOffer> {
  const { data } = await api.post<RequirementOffer>(`/requirements/${id}/accept`, input);
  return data;
}

// Counters with the farmer's own price. Unlike a fill, this waits on the buyer.
export async function offerOnRequirement(
  id: string,
  input: { quantity: number; pricePerUnit: number; message?: string },
): Promise<RequirementOffer> {
  const { data } = await api.post<RequirementOffer>(`/requirements/${id}/offers`, input);
  return data;
}

export async function myRequirementOffers(): Promise<RequirementOffer[]> {
  const { data } = await api.get<RequirementOffer[]>('/requirements/offers/my');
  return data;
}

export async function withdrawRequirementOffer(offerId: string): Promise<void> {
  await api.delete(`/requirements/offers/${offerId}`);
}

// --- Buyer actions on their own demand ---
export interface RequirementInput {
  cropName: string;
  cropVariety?: string;
  quantity: number;
  unit: Unit;
  qualityGrade: QualityGrade;
  pricePerUnit: number;
  /** Always INR: prices are typed against ₹ MSP and mandi anchors. */
  currency: 'INR';
  deliveryLocation: string;
  deliveryState: string;
  neededBy?: string;
  description?: string;
  organic: boolean;
  paymentTerms?: 'LC' | 'NET7' | 'NET15';
  deliveryTerms?: 'FOB' | 'CIF';
  forExport?: boolean;
  exportPort?: string;
  maxMoisturePct?: number | null;
  packing?: string | null;
  requiredDocs?: string[];
  /** 3, 7 or 14 to repeat; omitted or null for once. */
  repeatEveryDays?: number | null;
}

// A restock list: several crops for one delivery, posted together (all or none).
export async function createRequirementList(input: {
  listName?: string | null;
  items: Array<{ cropName: string; quantity: number; unit: Unit; qualityGrade: QualityGrade; pricePerUnit: number; organic?: boolean }>;
  deliveryLocation: string;
  deliveryState: string;
  neededBy?: string;
  description?: string;
  repeatEveryDays?: number | null;
}): Promise<{ listId: string; listName: string | null; requirements: BuyerRequirement[] }> {
  const { data } = await api.post('/requirements/list', input);
  return data;
}

// The ports and documents an export request can name. Served, not copied.
export async function fetchExportOptions(): Promise<ExportOptions> {
  const { data } = await api.get<ExportOptions>('/requirements/export-options');
  return data;
}

export async function myRequirements(status?: string, limit?: number, page?: number): Promise<RequirementFeedPage> {
  const { data } = await api.get<RequirementFeedPage>('/requirements/my', {
    params: { ...(status ? { status } : {}), ...(limit ? { limit } : {}), ...(page ? { page } : {}) },
  });
  return data;
}

export async function createRequirement(input: RequirementInput): Promise<BuyerRequirement> {
  const { data } = await api.post<BuyerRequirement>('/requirements', input);
  return data;
}

export async function closeRequirement(id: string): Promise<void> {
  await api.put(`/requirements/${id}/close`);
}

export async function offersForRequirement(id: string): Promise<RequirementOffer[]> {
  const { data } = await api.get<RequirementOffer[]>(`/requirements/${id}/offers`);
  return data;
}

export async function acceptRequirementOffer(offerId: string): Promise<RequirementOffer> {
  const { data } = await api.put<RequirementOffer>(`/requirements/offers/${offerId}/accept`);
  return data;
}

// The back-and-forth on an offer. The buyer counters with a lower price; the
// seller accepts that price (which makes the deal) or sends a new one.
export async function counterRequirementOffer(offerId: string, pricePerUnit: number): Promise<RequirementOffer> {
  const { data } = await api.put<RequirementOffer>(`/requirements/offers/${offerId}/counter`, { pricePerUnit });
  return data;
}

export async function reviseRequirementOffer(offerId: string, pricePerUnit: number): Promise<RequirementOffer> {
  const { data } = await api.put<RequirementOffer>(`/requirements/offers/${offerId}/revise`, { pricePerUnit });
  return data;
}

export async function acceptBuyerCounter(offerId: string): Promise<void> {
  await api.put(`/requirements/offers/${offerId}/accept-counter`);
}

/** Start, change or stop a request repeating. null stops it. */
export async function setRequirementRepeat(id: string, repeatEveryDays: number | null): Promise<BuyerRequirement> {
  const { data } = await api.put<BuyerRequirement>(`/requirements/${id}/repeat`, { repeatEveryDays });
  return data;
}

export async function rejectRequirementOffer(offerId: string): Promise<RequirementOffer> {
  const { data } = await api.put<RequirementOffer>(`/requirements/offers/${offerId}/reject`);
  return data;
}

// --- Farmer bid actions ---
/**
 * Accept on the terms the seller was shown. If the buyer has changed the
 * price or delivery terms since, the server refuses (409 BID_CHANGED).
 */
export async function acceptBid(
  id: string,
  shown: { bidPricePerUnit?: number; freightPaidBy?: FreightPayer } = {},
): Promise<Bid> {
  const { data } = await api.put<Bid>(`/bids/${id}/accept`, shown);
  return data;
}

export async function rejectBid(id: string): Promise<Bid> {
  const { data } = await api.put<Bid>(`/bids/${id}/reject`);
  return data;
}

export async function counterBid(id: string, counterPrice: number): Promise<Bid> {
  const { data } = await api.put<Bid>(`/bids/${id}/counter`, { counterPrice });
  return data;
}

// --- Transactions ---
export async function myTransactions(): Promise<Transaction[]> {
  const { data } = await api.get<Transaction[]>('/transactions');
  return data;
}

export async function transactionStats(): Promise<TransactionStats> {
  const { data } = await api.get<TransactionStats>('/transactions/stats');
  return data;
}

export async function updateDeliveryStatus(
  id: string,
  status: DeliveryStatus,
): Promise<Transaction> {
  const { data } = await api.patch<Transaction>(`/transactions/${id}/delivery`, { status });
  return data;
}

// --- AI plan: is it open, and has this account asked to be told? ---
export async function getAiPlan(): Promise<{ open: boolean; interested: boolean }> {
  const { data } = await api.get<{ open: boolean; interested: boolean }>('/ai-plan');
  return data;
}

export async function setAiPlanInterest(interested: boolean): Promise<{ open: boolean; interested: boolean }> {
  const { data } = await api.put<{ open: boolean; interested: boolean }>('/ai-plan/interest', { interested });
  return data;
}

// --- AI agent (refused with a 403 while the AI plan is not open) ---
export async function getAgentConfig(): Promise<AgentConfig> {
  const { data } = await api.get<AgentConfig>('/agent/config');
  return data;
}

export async function updateAgentConfig(input: Partial<AgentConfig>): Promise<AgentConfig> {
  const { data } = await api.put<AgentConfig>('/agent/config', input);
  return data;
}

export async function toggleAgent(): Promise<AgentConfig> {
  const { data } = await api.post<AgentConfig>('/agent/toggle');
  return data;
}

// --- Negotiations ---
export async function myNegotiations(): Promise<Negotiation[]> {
  const { data } = await api.get<Negotiation[]>('/negotiations');
  return data;
}

// --- Payments (Razorpay capture-only; reuses the web flow's order/verify API) ---
// createOrder mints (or reuses) a Razorpay order for a transaction; the returned
// keyId + orderId feed Checkout inside the in-app WebView. verifyPayment posts the
// signed Checkout handshake back so the server validates the HMAC and flips the
// transaction AWAITING_PAYMENT -> ESCROW. See server/src/services/payment.service.ts.
export interface PaymentOrder {
  orderId: string;
  amount: number; // smallest currency subunit (paise for INR)
  currency: string;
  keyId: string;
  transactionId: string;
}

export interface PaymentHandshake {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export async function createPaymentOrder(transactionId: string): Promise<PaymentOrder> {
  const { data } = await api.post<PaymentOrder>('/payments/order', { transactionId });
  return data;
}

/**
 * One Razorpay order for one or more retail shop orders, paid together: the
 * basket straight after checkout, or everything still owed. Asking again for
 * the same set hands back the same Razorpay order. Verify through
 * verifyRetailPayment, not verifyPayment, since the answer is not a Transaction.
 */
export interface RetailPaymentOrder {
  orderId: string;
  amount: number; // smallest currency subunit (paise for INR)
  currency: string;
  keyId: string;
  retailPaymentId: string;
  retailOrderIds: string[];
}

export async function createRetailPayment(retailOrderIds: string[]): Promise<RetailPaymentOrder> {
  const { data } = await api.post<RetailPaymentOrder>('/payments/order', { retailOrderIds });
  return data;
}

/** Same endpoint as verifyPayment; a retail payment answers with itself. */
export async function verifyRetailPayment(handshake: PaymentHandshake): Promise<{ id: string; paidAt: string | null }> {
  const { data } = await api.post<{ id: string; paidAt: string | null }>('/payments/verify', handshake);
  return data;
}

export async function verifyPayment(handshake: PaymentHandshake): Promise<Transaction> {
  const { data } = await api.post<Transaction>('/payments/verify', handshake);
  return data;
}

// --- Notifications (DB feed; live push arrives over the socket: notification:new) ---
export interface NotificationsPage {
  notifications: AppNotification[];
  total: number;
  unreadCount: number;
}

export async function fetchNotifications(limit = 30, offset = 0): Promise<NotificationsPage> {
  const { data } = await api.get<NotificationsPage>('/notifications', { params: { limit, offset } });
  return data;
}

export async function unreadNotificationCount(): Promise<number> {
  const { data } = await api.get<{ count: number }>('/notifications/unread-count');
  return data.count;
}

export async function markNotificationRead(id: string): Promise<void> {
  await api.patch(`/notifications/${id}/read`);
}

export async function markAllNotificationsRead(): Promise<void> {
  await api.patch('/notifications/read-all');
}

// These three name the account they are for, because they can be sent late and
// two people share a phone: the server refuses one that leaves with somebody
// else's credentials. They also give up, because the next one waits its turn.
const PHONE_TIMEOUT = { timeout: 15_000 };

/** Send this account's alerts to this phone. */
export async function registerPhone(userId: string, token: string): Promise<void> {
  await api.put('/notifications/phone', { userId, token }, { ...PHONE_TIMEOUT, ...WITH_SESSION });
}

/** Stop them. Works signed out, which is when it is usually needed. */
export async function forgetPhone(userId: string, token: string): Promise<void> {
  await api.post('/notifications/phone/forget', { userId, token }, PHONE_TIMEOUT);
}

export async function setNotificationPreferences(
  userId: string,
  prefs: { updates?: boolean; offers?: boolean },
): Promise<void> {
  await api.patch('/notifications/preferences', { userId, ...prefs }, PHONE_TIMEOUT);
}

// --- Live auctions (read via REST; bidding stays on the web client's socket) ---
export async function listAuctions(): Promise<Auction[]> {
  const { data } = await api.get<Auction[]>('/auctions');
  return data;
}

export async function getAuctionState(listingId: string): Promise<Auction> {
  const { data } = await api.get<Auction>(`/auctions/${listingId}`);
  return data;
}

// ---------------------------------------------------------------------------
// Address book
// ---------------------------------------------------------------------------
// All scoped to the caller by the session, so none of these takes a userId.

// Checkout sends these one after another, so one that never answers would hold
// up the rest. `owner` is the account it is for: a save still waiting when
// somebody else signs in on this phone must not run as them, and the server
// refuses it (ANOTHER_ACCOUNT).
const forOwner = (owner?: string) => ({ timeout: 20_000, headers: owner ? { 'X-For-User': owner } : {} });

export async function fetchAddresses(owner?: string): Promise<Address[]> {
  const { data } = await api.get<{ addresses: Address[] }>('/addresses', forOwner(owner));
  return data.addresses ?? [];
}

export async function createAddress(input: AddressInput, owner?: string): Promise<Address> {
  const { data } = await api.post<Address>('/addresses', input, forOwner(owner));
  return data;
}

export async function updateAddress(id: string, input: AddressInput, owner?: string): Promise<Address> {
  const { data } = await api.put<Address>(`/addresses/${id}`, input, forOwner(owner));
  return data;
}

/** Make this the one checkout starts on. The server demotes whichever held it. */
export async function setDefaultAddress(id: string): Promise<Address> {
  const { data } = await api.patch<Address>(`/addresses/${id}/default`);
  return data;
}

export async function deleteAddress(id: string): Promise<void> {
  await api.delete(`/addresses/${id}`);
}

// ---------------------------------------------------------------------------
// Wallet — prepaid credits
// ---------------------------------------------------------------------------
// All authenticated, and all scoped to the caller: there is no userId in any of
// these, so there is no call that can read or move somebody else's credits.

export async function fetchWallet(): Promise<Wallet> {
  const { data } = await api.get<Wallet>('/wallet');
  return data;
}

/** A page of the statement, newest first. */
export async function walletEntries(cursor?: string): Promise<{ entries: WalletEntry[]; nextCursor: string | null }> {
  const { data } = await api.get<{ entries: WalletEntry[]; nextCursor: string | null }>(
    '/wallet/entries',
    { params: cursor ? { cursor } : undefined },
  );
  return { entries: data.entries ?? [], nextCursor: data.nextCursor ?? null };
}

/** Start a top-up. Creates no credits: an order is only an intent. */
export async function createWalletTopup(amount: number): Promise<WalletTopupOrder> {
  const { data } = await api.post<WalletTopupOrder>('/wallet/topup/order', { amount });
  return data;
}

/**
 * Finish a top-up.
 *
 * Deliberately does NOT send the amount. The server reads what was actually
 * paid from Razorpay, because a client that could state its own top-up value
 * could mint credits for free.
 */
export async function verifyWalletTopup(handshake: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): Promise<{ balance: number; currency: string }> {
  const { data } = await api.post<{ balance: number; currency: string }>(
    '/wallet/topup/verify',
    handshake,
  );
  return data;
}

// Supply contracts. The buyer proposes from a lot; the seller answers; either
// side can end one. Batches show up as ordinary deals in Contracts.
export async function mySupplyContracts(): Promise<SupplyContract[]> {
  const { data } = await api.get<{ contracts: SupplyContract[] }>('/contracts/mine');
  return data.contracts;
}

export async function proposeSupplyContract(input: ProposeContractInput): Promise<SupplyContract> {
  const { data } = await api.post<SupplyContract>('/contracts', input);
  return data;
}

export async function respondSupplyContract(id: string, accept: boolean): Promise<SupplyContract> {
  const { data } = await api.put<SupplyContract>(`/contracts/${id}/respond`, { accept });
  return data;
}

export async function cancelSupplyContract(id: string): Promise<SupplyContract> {
  const { data } = await api.put<SupplyContract>(`/contracts/${id}/cancel`);
  return data;
}
