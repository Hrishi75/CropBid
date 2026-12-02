// =============================================================================
// Deleting a seller account takes the bank details with it
// =============================================================================
// A seller with settled deals cannot be erased: the other party is entitled to
// the record of a deal they were part of, so the profile row survives and its
// personal fields are scrubbed instead. /privacy states that bank details are
// among them, which makes this a published promise rather than an internal
// detail, and the scrub is a hand-written list of columns: exactly the kind of
// list a new column gets left out of.
//
// A payout account left behind on an anonymised profile is the worst of both
// outcomes: the name is gone, and the bank account is still there.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/prisma', () => {
  const tx = {
    user: { delete: vi.fn(), update: vi.fn() },
    farmerProfile: { update: vi.fn() },
    buyerProfile: { deleteMany: vi.fn() },
    creditApplication: { deleteMany: vi.fn() },
    bid: { deleteMany: vi.fn(), updateMany: vi.fn() },
    listing: { deleteMany: vi.fn(), updateMany: vi.fn() },
    agentConfig: { updateMany: vi.fn() },
    notification: { deleteMany: vi.fn() },
    address: { deleteMany: vi.fn() },
    negotiation: { updateMany: vi.fn(), deleteMany: vi.fn() },
    buyerRequirement: { updateMany: vi.fn() },
    requirementOffer: { deleteMany: vi.fn(), updateMany: vi.fn() },
    shipment: { updateMany: vi.fn() },
    waitlist: { deleteMany: vi.fn() },
    wallet: { deleteMany: vi.fn() },
    // Re-read under the locks; nothing new unless a test says so.
    walletEntry: { deleteMany: vi.fn(), count: vi.fn(() => Promise.resolve(0)) },
    transaction: { count: vi.fn(() => Promise.resolve(0)) },
    paymentCapture: { count: vi.fn(() => Promise.resolve(0)) },
    equipmentEnquiry: { deleteMany: vi.fn() },
    agriInputEnquiry: { deleteMany: vi.fn() },
    phoneChallenge: { deleteMany: vi.fn() },
    pendingSignup: { deleteMany: vi.fn() },
    auditLog: { create: vi.fn(), updateMany: vi.fn() },
    // The user and wallet locks inside the delete. Empty unless a test says otherwise.
    $queryRaw: vi.fn(() => Promise.resolve([])),
  };
  return {
    prisma: {
      user: { findUnique: vi.fn() },
      transaction: { count: vi.fn() },
      // No wallet history unless a test says so.
      walletEntry: { count: vi.fn(() => Promise.resolve(0)) },
      wallet: { findUnique: vi.fn(() => Promise.resolve(null)) },
      // No live supply contract unless a test says so.
      supplyContract: { count: vi.fn(() => Promise.resolve(0)) },
      listing: { findMany: vi.fn(() => Promise.resolve([])) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      __tx: tx,
    },
  };
});

vi.mock('./otpDelivery.service', () => ({
  deliverOtp: vi.fn(() => Promise.resolve({ channel: 'whatsapp' })),
  OtpDeliveryError: class extends Error {},
}));
vi.mock('./notification.helpers', () => ({}));
vi.mock('./imageStorage', () => ({ removeImage: vi.fn() }));

import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { deleteAccount } from './auth.service';

const mock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const tx = (prisma as unknown as { __tx: Record<string, Record<string, ReturnType<typeof vi.fn>>> }).__tx;

const PASSWORD = 'password123';

beforeEach(async () => {
  vi.clearAllMocks();
  mock(prisma.user.findUnique).mockResolvedValue({
    id: 'seller-1',
    role: 'FARMER',
    email: 'ramesh@example.com',
    phone: '9822055667',
    password: await bcrypt.hash(PASSWORD, 4),
    avatar: null,
    farmerProfile: {
      id: 'profile-1',
      userId: 'seller-1',
      payoutUpiId: 'ramesh@okhdfc',
      payoutAccountName: 'Ramesh Patil',
      payoutAccountNumber: '50100123456789',
      payoutIfsc: 'HDFC0001234',
    },
  });
  for (const [name, model] of Object.entries(tx)) {
    if (name === '$queryRaw') continue;
    for (const fn of Object.values(model as Record<string, ReturnType<typeof vi.fn>>)) fn.mockResolvedValue({ count: 0 });
  }
  (tx.$queryRaw as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  tx.walletEntry.count.mockResolvedValue(0);
  tx.transaction.count.mockResolvedValue(0);
  tx.paymentCapture.count.mockResolvedValue(0);
});

describe('a live supply contract', () => {
  it('refuses the delete, which would end the other side\'s agreement', async () => {
    mock((prisma as unknown as { supplyContract: { count: unknown } }).supplyContract.count).mockResolvedValueOnce(1);
    await expect(deleteAccount('seller-1', PASSWORD)).rejects.toMatchObject({ statusCode: 409 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

// A deal made, or an owed sale, since the first look. The second look is under
// the account's lock, so nothing new can appear after it.
describe('a deal that appears while the account is being deleted', () => {
  it.each([
    ['one with money in flight', [1, 0], undefined],
    ['a finished sale not yet paid to the seller', [0, 1], 'SELLER_PAYMENT_DUE'],
  ] as const)('%s stops the delete', async (_name, [inFlight, stillDue], code) => {
    mock(prisma.transaction.count).mockResolvedValue(0);
    // Told apart by what each asks for, not by call order.
    tx.transaction.count.mockImplementation(async ({ where }: { where: { paymentStatus?: unknown } }) =>
      where.paymentStatus === 'RELEASED' ? stillDue : where.paymentStatus ? inFlight : 0);

    await expect(deleteAccount('seller-1', PASSWORD)).rejects.toMatchObject({ statusCode: 409, code });

    expect(tx.user.delete).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.farmerProfile.update).not.toHaveBeenCalled();
  });
});

describe('anonymising a seller who has settled deals', () => {
  beforeEach(() => {
    // No money in flight, but a deal on the record: the row has to survive.
    mock(prisma.transaction.count).mockResolvedValueOnce(0).mockResolvedValueOnce(3);
  });

  it('clears every payout column, not just the old bankDetails blob', async () => {
    await deleteAccount('seller-1', PASSWORD);

    const scrubbed = tx.farmerProfile.update.mock.calls.at(-1)?.[0].data;
    expect(scrubbed).toMatchObject({
      payoutUpiId: null,
      payoutAccountName: null,
      payoutAccountNumber: null,
      payoutIfsc: null,
    });
  });

  it('scrubs the shop name, address, licence numbers and PAN, which identify them too', async () => {
    await deleteAccount('seller-1', PASSWORD);

    const scrubbed = tx.farmerProfile.update.mock.calls.at(-1)?.[0].data;
    expect(scrubbed).toMatchObject({
      businessName: null,
      address: null,
      fssaiLicense: null,
      gstin: null,
      pan: null,
      farmerId: null,
    });
  });

  // The rows below survive a kept deal, and each one still led back to the
  // person after the old scrub had run.
  it('deletes their saved addresses', async () => {
    await deleteAccount('seller-1', PASSWORD);
    expect(tx.address.deleteMany).toHaveBeenCalledWith({ where: { userId: 'seller-1' } });
  });

  it('clears the delivery address and phone copied onto every bid they placed', async () => {
    await deleteAccount('seller-1', PASSWORD);
    expect(tx.bid.updateMany).toHaveBeenCalledWith({
      where: { buyerId: 'seller-1' },
      data: { deliveryAddress: null, contactPhone: null },
    });
  });

  it('removes their end of every shipment address', async () => {
    await deleteAccount('seller-1', PASSWORD);
    const wheres = tx.shipment.updateMany.mock.calls.map((c) => c[0].where);
    expect(wheres).toContainEqual({ transaction: { buyerId: 'seller-1' } });
    expect(wheres).toContainEqual({ transaction: { farmerId: 'seller-1' } });
  });

  it('deletes their enquiries', async () => {
    await deleteAccount('seller-1', PASSWORD);
    expect(tx.equipmentEnquiry.deleteMany).toHaveBeenCalledWith({ where: { userId: 'seller-1' } });
    expect(tx.agriInputEnquiry.deleteMany).toHaveBeenCalledWith({ where: { userId: 'seller-1' } });
  });

  it('overwrites the delivery place on every request they posted', async () => {
    await deleteAccount('seller-1', PASSWORD);
    const all = tx.buyerRequirement.updateMany.mock.calls.map((c) => c[0]).find((c) => !c.where.status)!;
    expect(all.data.deliveryLocation).not.toBeUndefined();
    expect(all.data.deliveryLocation).toBe(all.data.deliveryState);
    expect(all.data.deliveryLocation).toMatch(/Removed/);
  });

  it('closes their open requests and stops every one repeating', async () => {
    await deleteAccount('seller-1', PASSWORD);
    const calls = tx.buyerRequirement.updateMany.mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual({ where: { buyerId: 'seller-1', status: 'OPEN' }, data: { status: 'CLOSED' } });
    expect(calls.some((c) => c.where.buyerId === 'seller-1' && !c.where.status && c.data.nextRepeatAt === null)).toBe(true);
  });

  it('removes sign-in codes and waitlist rows kept under their email or phone', async () => {
    await deleteAccount('seller-1', PASSWORD);
    const byIdentifier = { where: { OR: [{ email: 'ramesh@example.com' }, { phone: '9822055667' }] } };
    expect(tx.phoneChallenge.deleteMany).toHaveBeenCalledWith(byIdentifier);
    expect(tx.pendingSignup.deleteMany).toHaveBeenCalledWith(byIdentifier);
    expect(tx.waitlist.deleteMany).toHaveBeenCalledWith({ where: { email: 'ramesh@example.com' } });
  });

  it('unlinks Google, so it cannot sign in to the anonymised shell', async () => {
    await deleteAccount('seller-1', PASSWORD);

    const scrubbed = tx.user.update.mock.calls.at(-1)?.[0].data;
    expect(scrubbed).toMatchObject({ googleId: null, refreshToken: null });
  });

  it('removes a business credit application with the account', async () => {
    await deleteAccount('seller-1', PASSWORD);

    expect(tx.creditApplication.deleteMany).toHaveBeenCalledWith({ where: { userId: 'seller-1' } });
  });
});

describe('deleting a seller with nothing settled', () => {
  it('drops the row outright, payout details and all', async () => {
    mock(prisma.transaction.count).mockResolvedValue(0);

    await deleteAccount('seller-1', PASSWORD);

    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 'seller-1' } });
    expect(tx.farmerProfile.update).not.toHaveBeenCalled();
  });
});

// Wallet entries cascade with the user row, so a hard delete would keep the
// money and lose the record of whose it was.
describe('deleting an account with wallet history and no deals', () => {
  it('anonymises instead of deleting the row', async () => {
    mock(prisma.transaction.count).mockResolvedValue(0);
    mock((prisma as unknown as { walletEntry: { count: unknown } }).walletEntry.count).mockResolvedValueOnce(2);

    await deleteAccount('seller-1', PASSWORD);

    expect(tx.user.delete).not.toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalled();
  });
});

// Credits are their money, and anonymising would strand it behind a login
// that no longer works. Returning it is a manual transfer, so the delete waits.
describe('deleting an account with credits left in the wallet', () => {
  it('refuses before touching anything', async () => {
    mock((prisma as unknown as { wallet: { findUnique: unknown } }).wallet.findUnique).mockResolvedValueOnce({ balance: 250 });
    await expect(deleteAccount('seller-1', PASSWORD)).rejects.toMatchObject({ statusCode: 409 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a top-up that landed after the first check, under the wallet lock', async () => {
    mock(prisma.transaction.count).mockResolvedValue(0);
    (tx.$queryRaw as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([{ id: 'seller-1' }]) // the user row
      .mockResolvedValueOnce([{ balance: 100 }]); // the wallet
    await expect(deleteAccount('seller-1', PASSWORD)).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.user.delete).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  // A first top-up creates the wallet, so before it there is no wallet row to
  // lock. The user-row lock makes it wait, and the history is read again.
  it('anonymises rather than hard-deletes when wallet history appears under the lock', async () => {
    mock(prisma.transaction.count).mockResolvedValue(0);
    mock(tx.walletEntry.count).mockResolvedValueOnce(1);
    await deleteAccount('seller-1', PASSWORD);
    expect((tx.$queryRaw as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0].join('')).toMatch(/FROM "User" WHERE id = .* FOR UPDATE/);
    expect(tx.user.delete).not.toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalled();
  });
});
