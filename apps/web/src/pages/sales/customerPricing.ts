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

export function salesPriceKey(itemId: string, itemUnitId?: string): string {
  return `${itemId}:${itemUnitId ?? ''}`;
}

export function rememberSalesPriceSuggestion(
  suggestions: Map<string, string | undefined>,
  itemId: string,
  itemUnitId: string | undefined,
  price: string | undefined,
): void {
  suggestions.set(salesPriceKey(itemId, itemUnitId), price);
}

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

export function repriceSalesLinesByList<T extends SalesFormLinePrice>(
  lines: readonly T[],
  previous: ReadonlyMap<string, string | undefined>,
  next: ReadonlyMap<string, string | undefined>,
): T[] {
  return lines.map((line) => {
    if (!line.itemId) return line;
    const key = salesPriceKey(line.itemId, line.itemUnitId);
    const nextPrice = next.get(key);
    if (nextPrice === undefined) return line;
    const priceKey = 'price' in line ? 'price' : 'unitPrice';
    const current = line[priceKey];
    const previousPrice = previous.get(key);
    const automatic =
      current == null ||
      current.trim() === '' ||
      (previousPrice !== undefined && dec(current).eq(previousPrice));
    return automatic ? { ...line, [priceKey]: nextPrice } : line;
  });
}

type SalesFormLinePrice = {
  itemId?: string;
  itemUnitId?: string;
  price?: string | null;
  unitPrice?: string | null;
};
