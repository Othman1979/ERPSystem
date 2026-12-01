import Decimal from 'decimal.js';
import type { CustomerTaxTreatment } from '@erp/api-client';
import { dec, round3 } from '../../format/number';

export interface SalesPriceItem {
  salePrice?: string | null;
  taxCategoryId?: string | null;
}

export function defaultSalesUnitPrice(
  item: SalesPriceItem,
  treatment: CustomerTaxTreatment,
  pricesIncludeTax: boolean,
  taxRate: string | undefined,
): string | undefined {
  if (!item.salePrice) return undefined;
  if (treatment === 'STANDARD' || !pricesIncludeTax) return item.salePrice;
  return round3(dec(item.salePrice).div(new Decimal(1).plus(dec(taxRate).div(100)))).toFixed(3);
}

type SalesPriceLine = { itemId?: string; price?: string | null; unitPrice?: string | null };

export function redefaultSalesPrices<T extends SalesPriceLine>(
  lines: T[],
  previousTreatment: CustomerTaxTreatment | undefined,
  nextTreatment: CustomerTaxTreatment,
  pricesIncludeTax: boolean,
  itemFor: (id: string) => SalesPriceItem | undefined,
  taxRateFor: (item: SalesPriceItem) => string | undefined,
): T[] {
  if (!previousTreatment || previousTreatment === nextTreatment) return lines;
  return lines.map((line) => {
    if (!line.itemId) return line;
    const key = 'price' in line ? 'price' : 'unitPrice';
    const currentPrice = line[key];
    const item = itemFor(line.itemId);
    if (currentPrice == null || !item) return line;
    const taxRate = taxRateFor(item);
    const oldDefault = defaultSalesUnitPrice(item, previousTreatment, pricesIncludeTax, taxRate);
    if (oldDefault === undefined || !dec(currentPrice).eq(oldDefault)) return line;
    const nextDefault = defaultSalesUnitPrice(item, nextTreatment, pricesIncludeTax, taxRate);
    return nextDefault === undefined ? line : { ...line, [key]: nextDefault };
  });
}
