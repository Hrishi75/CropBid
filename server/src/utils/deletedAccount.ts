// An anonymised account keeps its row (deals and wallet entries point at it)
// under an address nobody can receive mail at. Two places need to agree on
// that address: the one that writes it, and anything about to give money to an
// account that may have been deleted since the payment was started.

const DELETED_EMAIL_DOMAIN = '@cropbid.invalid';

export function deletedAccountEmail(userId: string): string {
  return `deleted-${userId}${DELETED_EMAIL_DOMAIN}`;
}

export function isDeletedAccount(user: { email: string | null }): boolean {
  return user.email?.endsWith(DELETED_EMAIL_DOMAIN) ?? false;
}
