import { describe, expect, it } from 'vitest';
import { defaultSalesUnitPrice, redefaultSalesPrices } from './customerPricing';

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
});
