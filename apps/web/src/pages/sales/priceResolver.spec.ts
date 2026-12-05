import { describe, expect, it } from 'vitest';
import { resolvePrice } from './priceResolver';

describe('sales price list resolver', () => {
  const base = {
    priceListId: '2',
    retailPriceListId: '1',
    unitId: '20',
    baseUnitId: '10',
    factorToBase: '12',
    salePrice: '1.250',
    storedPrices: [],
  };

  it('uses an exact unit override before computing from the base price', () => {
    expect(
      resolvePrice({
        ...base,
        storedPrices: [
          { priceListId: '2', unitId: '10', price: '1.000' },
          { priceListId: '2', unitId: '20', price: '11.500' },
        ],
      }),
    ).toEqual({ price: '11.5', source: 'LIST' });
  });

  it('computes a non-base unit from the selected list base price', () => {
    expect(resolvePrice({ ...base, storedPrices: [{ priceListId: '2', unitId: '10', price: '1.000' }] }))
      .toEqual({ price: '12', source: 'COMPUTED' });
  });

  it('falls back to RETAIL and rounds half up', () => {
    expect(resolvePrice({ ...base, priceListId: '3', unitId: '10', salePrice: '1.2345' }))
      .toEqual({ price: '1.235', source: 'RETAIL' });
  });

  it('returns null when neither the selected list nor RETAIL has a price', () => {
    expect(resolvePrice({ ...base, unitId: '10', salePrice: null })).toEqual({ price: null, source: null });
  });
});
