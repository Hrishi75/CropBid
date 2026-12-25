// =============================================================================
// Address book — where a shopper has things delivered
// =============================================================================
// Every function here is scoped to one user, and the userId always comes from
// the session rather than the request body. There is no shape of request that
// reads or edits somebody else's addresses.
//
// EXACTLY ONE DEFAULT, and it is this file's job rather than the database's.
// A partial unique index (`WHERE isDefault`) cannot express it, because setting
// a new default UPDATEs the old row rather than deleting it: the constraint
// fires mid-transaction on a state that is about to be corrected one statement
// later. So the invariant is held by doing both writes inside one transaction,
// clear-then-set, and never one without the other.
//
// A TRANSACTION ALONE IS NOT ENOUGH, which review caught. Under READ COMMITTED
// two simultaneous first-address requests both count zero rows and both mark
// their own row default. All four write paths therefore take an advisory lock
// on the user's book as their first statement: see `lockAddressBook`. Delete
// is one of them, because it promotes a replacement when it removes the
// default and that promotion races anybody else's.
// =============================================================================

import { prisma } from '../lib/prisma';
import { ApiError } from '../utils/ApiError';
import { spotIn, type Spot } from '../utils/deliverySpot';
import type { Prisma } from '../generated/prisma/client';

/** Longest an address line may be. Generous: Indian addresses run long. */
const MAX_LINE = 500;
const MAX_LABEL = 40;

export interface AddressInput {
  label: string;
  line: string;
  city: string;
  phone?: string | null;
  landmark?: string | null;
  isDefault?: boolean;
  /** The door itself (utils/deliverySpot). Null removes it. Left out, see `spotColumns`. */
  spot?: Spot | null;
}

/** Default first, then newest. The order the picker shows them in. */
export async function listAddresses(userId: string) {
  return prisma.address.findMany({
    where: { userId },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
  });
}

function clean(input: AddressInput) {
  const label = input.label?.trim();
  const line = input.line?.trim();
  const city = input.city?.trim();

  if (!label) throw new ApiError(400, 'Give this address a name, like Home or Office');
  if (!line) throw new ApiError(400, 'Enter the address');
  if (!city) throw new ApiError(400, 'Pick the city this address is in');

  return {
    label: label.slice(0, MAX_LABEL),
    line: line.slice(0, MAX_LINE),
    city,
    phone: input.phone?.trim() || null,
    landmark: input.landmark?.trim()?.slice(0, MAX_LINE) || null,
  };
}

/**
 * What a write does to the saved spot. Left out by app builds that do not know
 * about it, so an edit through one keeps the spot only while the address is
 * still the same: a new house with the old house's spot is a bag at the wrong
 * door.
 */
function spotColumns(input: AddressInput, next: { line: string; city: string }, was?: { line: string; city: string }) {
  if (input.spot === undefined && was && was.line === next.line && was.city === next.city) return {};
  return input.spot ? spotIn(next.city, input.spot) : { lat: null, lng: null };
}

/**
 * Serialise every write to one user's address book.
 *
 * `createAddress` counts existing rows and marks the first as default. Under
 * READ COMMITTED two simultaneous first-address requests both see zero, both
 * insert, and both set their own row default: the exactly-one invariant breaks
 * and neither transaction did anything wrong on its own.
 *
 * An ADVISORY lock rather than row locks, because the thing being protected is
 * "this user's set of addresses" and on the create path the rows do not exist
 * yet, so there is nothing to SELECT FOR UPDATE. It is transaction-scoped, so
 * it releases on commit or rollback with no unlock to forget.
 *
 * `hashtext` collides in principle; a collision costs two unrelated users a
 * few milliseconds of waiting on each other and nothing else.
 */
async function lockAddressBook(tx: Prisma.TransactionClient, userId: string) {
  // $executeRaw, not $queryRaw: the function returns void and Prisma cannot
  // deserialise a void column, so $queryRaw throws on every call. That would
  // have taken out every address write, which is what the concurrency tests
  // caught.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`addressbook:${userId}`}))`;
}

/**
 * Make one address the default, clearing whichever held it.
 *
 * Always called inside a transaction that already holds the book's lock, so
 * there is never a committed moment with two defaults or none.
 */
async function makeDefault(tx: Prisma.TransactionClient, userId: string, addressId: string) {
  await tx.address.updateMany({
    where: { userId, isDefault: true, NOT: { id: addressId } },
    data: { isDefault: false },
  });
  await tx.address.update({ where: { id: addressId }, data: { isDefault: true } });
}

export async function createAddress(userId: string, input: AddressInput) {
  const data = clean(input);

  return prisma.$transaction(async (tx) => {
    await lockAddressBook(tx, userId);

    // THE FIRST ADDRESS IS ALWAYS THE DEFAULT, whatever the request said. An
    // address book whose only entry is not the default gives checkout nothing
    // to start on, and the shopper has to go and pick the one thing there is.
    const existing = await tx.address.count({ where: { userId } });
    const shouldDefault = existing === 0 || input.isDefault === true;

    const address = await tx.address.create({
      data: { ...data, ...spotColumns(input, data), userId, isDefault: false },
    });

    if (shouldDefault) await makeDefault(tx, userId, address.id);

    return tx.address.findUniqueOrThrow({ where: { id: address.id } });
  });
}

export async function updateAddress(userId: string, addressId: string, input: AddressInput) {
  const data = clean(input);

  return prisma.$transaction(async (tx) => {
    await lockAddressBook(tx, userId);
    // Ownership checked inside the transaction and by userId, not just by id.
    // `update` on an id alone would happily edit a row belonging to somebody
    // else, and the id is the only thing a client supplies.
    const owned = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!owned) throw new ApiError(404, 'Address not found');

    await tx.address.update({ where: { id: addressId }, data: { ...data, ...spotColumns(input, data, owned) } });

    if (input.isDefault === true) await makeDefault(tx, userId, addressId);

    return tx.address.findUniqueOrThrow({ where: { id: addressId } });
  });
}

export async function setDefaultAddress(userId: string, addressId: string) {
  return prisma.$transaction(async (tx) => {
    await lockAddressBook(tx, userId);
    const owned = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!owned) throw new ApiError(404, 'Address not found');
    await makeDefault(tx, userId, addressId);
    return tx.address.findUniqueOrThrow({ where: { id: addressId } });
  });
}

export async function deleteAddress(userId: string, addressId: string) {
  await prisma.$transaction(async (tx) => {
    // DELETE TAKES THE LOCK TOO, which the first pass missed. It ends in a
    // promotion like the others do: deleting the default while another request
    // promotes a different row lets the delete's automatic promotion land last
    // and quietly overwrite the choice the shopper just made.
    await lockAddressBook(tx, userId);
    const owned = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!owned) throw new ApiError(404, 'Address not found');

    await tx.address.delete({ where: { id: addressId } });

    // DELETING THE DEFAULT PROMOTES ANOTHER. Leaving the book with no default
    // is a state nothing else in the app expects: checkout would open with
    // nothing selected even though the shopper has three addresses saved.
    if (owned.isDefault) {
      const next = await tx.address.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' },
      });
      if (next) await makeDefault(tx, userId, next.id);
    }
  });
}
