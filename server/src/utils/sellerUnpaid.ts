// A finished sale nobody has recorded paying the seller for. One rule, used by
// the sellers-to-pay queue and by account deletion, so a sale that stops a
// seller deleting their account is always one an admin can see and settle.
//
// Its own file so auth.service does not import the money service, and
// everything that pulls in, for one constant.
export const SELLER_UNPAID = { paymentStatus: 'RELEASED', sellerPayment: null } as const;
