import { describe, expect, it } from 'vitest';
import {
  defaultSalesUnitPrice,
  redefaultSalesPrices,
  repriceSalesLinesByList,
  rememberSalesPriceSuggestion,
} from './customerPricing';

describe('customer-specific inclusive price defaults', () => {
  const item = { salePrice: '116.000', taxCategoryId: 'T16' };

  it('uses the item category rate and rounds the suggested price to three decimals', () => {
    expect(defaultSalesUnitPrice(item, 'EXEMPT_ENTITY', true, '16')).toBe('100.000');
    expect(defaultSalesUnitPrice(item, 'EXEMPT_ENTITY', true, '0')).toBe('116.000');
    expect(defaultSalesUnitPrice(item, 'EXEMPT_ENTITY', false, '16')).toBe('116.000');
  });

  it('re-defaults only lines whose price still matches the previous default', () => {
    const lines = [
      { key: 1, itemId: '1', price: '116.000' },
      { key: 2, itemId: '1', price: '115.000' },
    ];
    expect(
      redefaultSalesPrices(lines, 'STANDARD', 'EXPORT', true, () => item, () => '16'),
    ).toEqual([
      { key: 1, itemId: '1', price: '100.000' },
      { key: 2, itemId: '1', price: '115.000' },
    ]);
  });

  it('re-defaults a line entered before the first zero-rated customer selection', () => {
    expect(
      redefaultSalesPrices([{ itemId: '1', price: '116.000' }], 'STANDARD', 'EXPORT', true, () => item, () => '16'),
    ).toEqual([{ itemId: '1', price: '100.000' }]);
  });

  it('re-prices only lines that still match their previous list suggestion', () => {
    const previous = new Map([
      ['1:pcs', '1.000'],
      ['1:box', '12.000'],
    ]);
    const next = new Map([
      ['1:pcs', '1.150'],
      ['1:box', '11.500'],
    ]);
    expect(
      repriceSalesLinesByList(
        [
          { key: 1, itemId: '1', itemUnitId: 'pcs', unitPrice: '1.000' },
          { key: 2, itemId: '1', itemUnitId: 'box', unitPrice: '12.000' },
          { key: 3, itemId: '1', itemUnitId: 'pcs', unitPrice: '0.950' },
        ],
        previous,
        next,
      ),
    ).toEqual([
      { key: 1, itemId: '1', itemUnitId: 'pcs', unitPrice: '1.150' },
      { key: 2, itemId: '1', itemUnitId: 'box', unitPrice: '11.500' },
      { key: 3, itemId: '1', itemUnitId: 'pcs', unitPrice: '0.950' },
    ]);
  });

  it('re-prices the fallback recorded when an item or unit is selected before list resolution', () => {
    const previous = new Map<string, string | undefined>();
    rememberSalesPriceSuggestion(previous, '1', undefined, '1.000');
    expect(
      repriceSalesLinesByList(
        [{ key: 1, itemId: '1', unitPrice: '1.000' }],
        previous,
        new Map([['1:', '1.150']]),
      ),
    ).toEqual([{ key: 1, itemId: '1', unitPrice: '1.150' }]);

    rememberSalesPriceSuggestion(previous, '1', 'carton', '12.000');
    expect(
      repriceSalesLinesByList(
        [{ key: 2, itemId: '1', itemUnitId: 'carton', unitPrice: '12.000' }],
        previous,
        new Map([['1:carton', '11.500']]),
      ),
    ).toEqual([{ key: 2, itemId: '1', itemUnitId: 'carton', unitPrice: '11.500' }]);
  });
});
