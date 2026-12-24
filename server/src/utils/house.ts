// =============================================================================
// CropBid's own seller account
// =============================================================================
// Fresh is sold by CropBid itself (CLAUDE.md §3e). A household order needs a
// seller, a listing and a transaction, so CropBid has a seller account like
// anyone else's, and the basket, the delivery fee, the payment, cancelling and
// refunds all work on a Fresh order with no second copy of any of them.
//
// Fixed ids rather than a flag on the account: every place that has to treat
// CropBid differently (no 2% to itself, no truck to book, no "add your bank
// details") holds a user id already, and there can only ever be one row.
//
// Nobody can sign in to it: it has no email, no phone, no password and no
// Google id. Admins run it from Admin → Fresh.
// =============================================================================

export const HOUSE_USER_ID = 'c20bb1d0-f2e5-4000-8000-000000000001';
export const HOUSE_PROFILE_ID = 'c20bb1d0-f2e5-4000-8000-000000000002';
export const HOUSE_NAME = 'CropBid Fresh';

export const isHouse = (userId: string | null | undefined): boolean => userId === HOUSE_USER_ID;
