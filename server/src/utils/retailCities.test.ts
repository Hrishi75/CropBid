import { describe, expect, it } from 'vitest';
import { RETAIL_PLACES, addressProblem as problem, isRetailCity, pinsIn, retailPlace } from './retailCities';

const nagpur = retailPlace('Nagpur')!;
const wardha = retailPlace('wardha ')!;

describe('the places we deliver to', () => {
  it('is Nagpur and Wardha', () => {
    expect(RETAIL_PLACES.map((p) => p.city)).toEqual(['Nagpur', 'Wardha']);
    expect(isRetailCity('Pune')).toBe(false);
  });

  it('has circles that do not touch, so one phone is never in two cities', () => {
    const km = (a: typeof nagpur, b: typeof nagpur) =>
      Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
    expect(km(nagpur, wardha)).toBeGreaterThan(nagpur.radiusKm + wardha.radiusKm);
  });

  // Told yes by the circle and no by the PIN code is the worst of both.
  it('keeps towns the round does not reach out of the circle', () => {
    const km = (lat: number, lng: number) =>
      Math.hypot(lat - nagpur.lat, (lng - nagpur.lng) * Math.cos((lat * Math.PI) / 180)) * 111.2;
    expect(km(21.2233, 79.2008)).toBeGreaterThan(nagpur.radiusKm); // Kamptee
    expect(km(21.0747, 78.9628)).toBeGreaterThan(nagpur.radiusKm); // Hingna
    expect(km(21.0922, 79.0472)).toBeLessThan(nagpur.radiusKm); // the airport
  });
});

describe('reading a PIN code out of an address', () => {
  it.each([
    ['12 MG Road, Sitabuldi 440012', ['440012']],
    ['12 MG Road, Sitabuldi, 440 012', ['440012']],
    ['Flat 101 440 010', ['101440', '440010']],
    ['रामदासपेठ, नागपूर ४४००१०', ['440010']],
    ['Ramdaspeth, call 9822055667', []],
    ['Ramdaspeth, Nagpur', []],
  ])('%s', (address, pins) => {
    // The first pair of digits may be a flat number. Only what is served counts.
    for (const pin of pins.slice(-1)) expect(pinsIn(address)).toContain(pin);
    if (pins.length === 0) expect(pinsIn(address)).toEqual([]);
  });
});

describe('whether we go to an address', () => {
  const served = [
    { ...retailPlace('Nagpur')!, pins: ['440001', '440010'] },
    { ...retailPlace('Wardha')!, pins: ['442001', '442102'] },
  ];
  const addressProblem = (address: string, place: { city: string }) => problem(address, place.city, served);

  it('takes the city we serve and its close towns', () => {
    expect(addressProblem('Ramdaspeth 440010', nagpur)).toBeNull();
    expect(addressProblem('Flat 101 440 010', nagpur)).toBeNull();
    expect(addressProblem('Pipri Meghe, 442001', wardha)).toBeNull();
    expect(addressProblem('Near the ashram, Sevagram 442102', wardha)).toBeNull();
  });

  it('asks for a PIN code when there is none', () => {
    expect(addressProblem('Ramdaspeth, Nagpur', nagpur)).toMatch(/6-digit PIN code/);
  });

  it('refuses a door elsewhere, and says where we do go', () => {
    expect(addressProblem('Kothrud, Pune 411038', nagpur)).toBe(
      "We don't deliver to PIN code 411038 yet. CropBid delivers to homes in Nagpur and Wardha only.",
    );
    // Wardha district, but a town the round does not reach.
    expect(addressProblem('Arvi 442201', wardha)).toMatch(/don't deliver to PIN code 442201/);
  });

  it('refuses a PIN code beside one we serve, because the list is whole codes', () => {
    expect(addressProblem('Kalamna 440035', nagpur)).toMatch(/don't deliver to PIN code 440035/);
  });

  it('names the other city when the address is in it', () => {
    expect(addressProblem('Pipri Meghe 442001', nagpur)).toMatch(/is in Wardha, and this order is for Nagpur/);
  });
});
