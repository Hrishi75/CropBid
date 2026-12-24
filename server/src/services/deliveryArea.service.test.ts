// =============================================================================
// The PIN codes CropBid delivers to, against a real Postgres
// =============================================================================
// What has to hold (deliveryArea.service.ts):
//   - a code an admin adds or takes off counts on the very next order
//   - a code is on one city's round, even when two admins add it at once
//   - a batch goes on whole or not at all
// The codes used here start 999, which India does not issue, so the list the
// migration loads is never touched.
// =============================================================================

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./push.service', () => ({ pushToUser: vi.fn(() => Promise.resolve()) }));

import { prisma } from '../lib/prisma';
import { addressProblem } from '../utils/retailCities';
import { getRetailCities } from './browse.service';
import { addDeliveryPins, listDeliveryAreas, removeDeliveryPin, servedPlaces } from './deliveryArea.service';

const clean = () => prisma.deliveryPin.deleteMany({ where: { pin: { startsWith: '999' } } });
const rows = () => prisma.deliveryPin.findMany({
  where: { pin: { startsWith: '999' } }, orderBy: { pin: 'asc' }, select: { pin: true, city: true, area: true },
});

beforeEach(clean);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe('the list it starts with', () => {
  it('has both cities, and leaves out the towns the round does not reach', async () => {
    const [nagpur, wardha] = await servedPlaces();
    expect(nagpur.pins).toEqual(expect.arrayContaining(['440001', '440010', '440037']));
    expect(nagpur.pins).not.toContain('441001');
    expect(wardha.pins).toEqual(expect.arrayContaining(['442001', '442003', '442102']));
  });
});

describe('adding and taking off', () => {
  it('counts on the next order and on the city screen, both ways', async () => {
    const blocked = async () => addressProblem('House 5, 999001', 'Wardha', await servedPlaces());
    expect(await blocked()).toMatch(/don't deliver to PIN code 999001/);

    expect(await addDeliveryPins({ city: 'wardha', pins: ['999001'], area: 'Seloo' })).toMatchObject({ city: 'Wardha', added: 1 });
    expect(await blocked()).toBeNull();
    expect((await getRetailCities()).find((c) => c.city === 'Wardha')!.pins).toContain('999001');

    await removeDeliveryPin('999001');
    expect(await blocked()).toMatch(/don't deliver/);
    await expect(removeDeliveryPin('999001')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('reads Hindi digits, and treats one already there as done, renaming it', async () => {
    await addDeliveryPins({ city: 'Nagpur', pins: ['९९९००२', ' 999002 '], area: 'Old name' });
    expect(await addDeliveryPins({ city: 'Nagpur', pins: ['999002'] })).toMatchObject({ added: 0 });
    expect(await rows()).toEqual([{ pin: '999002', city: 'Nagpur', area: 'Old name' }]);
    await addDeliveryPins({ city: 'Nagpur', pins: ['999002'], area: 'New name' });
    expect(await rows()).toEqual([{ pin: '999002', city: 'Nagpur', area: 'New name' }]);
  });

  it('refuses the whole batch over one bad code, a city we do not serve, or one on the other round', async () => {
    await expect(addDeliveryPins({ city: 'Nagpur', pins: ['999003', '99900'] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(addDeliveryPins({ city: 'Pune', pins: ['999003'] })).rejects.toMatchObject({ statusCode: 400 });
    await addDeliveryPins({ city: 'Wardha', pins: ['999004'], area: 'Theirs' });
    await expect(addDeliveryPins({ city: 'Nagpur', pins: ['999003', '999004'], area: 'Ours' }))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('999004 (Wardha)') });
    expect(await rows()).toEqual([{ pin: '999004', city: 'Wardha', area: 'Theirs' }]);
  });

  it('gives a code to one city when two admins add it at once', async () => {
    for (let round = 0; round < 10; round++) {
      await clean();
      const results = await Promise.allSettled([
        addDeliveryPins({ city: 'Nagpur', pins: ['999005'], area: 'N' }),
        addDeliveryPins({ city: 'Wardha', pins: ['999005'], area: 'W' }),
      ]);
      const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.city] : []));
      expect(won).toHaveLength(1);
      expect(await rows()).toEqual([{ pin: '999005', city: won[0], area: won[0][0] }]);
    }
  });

  it('shows an admin the area names, which shoppers are not sent', async () => {
    await addDeliveryPins({ city: 'Nagpur', pins: ['999006'], area: 'Test area' });
    const mine = (await listDeliveryAreas()).find((p) => p.city === 'Nagpur')!;
    expect(mine.pins).toContainEqual({ pin: '999006', area: 'Test area' });
    expect(JSON.stringify(await getRetailCities())).not.toContain('Test area');
  });
});
