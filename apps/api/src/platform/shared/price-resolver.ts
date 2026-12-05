import { Decimal, round3 } from '../../common/decimal/decimal.utils.js';

export type PriceResolutionSource = 'LIST' | 'COMPUTED' | 'RETAIL';

export interface StoredPrice {
  priceListId: string;
  unitId: string;
  price: string;
}

export interface ResolvedPrice {
  price: string | null;
  source: PriceResolutionSource | null;
}

export interface ResolvePriceInput {
  priceListId: string;
  retailPriceListId: string;
  unitId: string;
  baseUnitId: string;
  factorToBase: string;
  salePrice: string | null;
  storedPrices: StoredPrice[];
}

export function resolvePrice(input: ResolvePriceInput): ResolvedPrice {
  const findStored = (priceListId: string, unitId: string) =>
    input.storedPrices.find((row) => row.priceListId === priceListId && row.unitId === unitId)?.price;

  const fromList = (priceListId: string): ResolvedPrice => {
    const exact = findStored(priceListId, input.unitId);
    if (exact !== undefined) return { price: round3(exact).toString(), source: 'LIST' };

    if (input.unitId !== input.baseUnitId) {
      const basePrice =
        priceListId === input.retailPriceListId
          ? input.salePrice
          : findStored(priceListId, input.baseUnitId);
      if (basePrice !== undefined && basePrice !== null) {
        return {
          price: round3(new Decimal(basePrice).mul(input.factorToBase)).toString(),
          source: 'COMPUTED',
        };
      }
    } else if (priceListId === input.retailPriceListId && input.salePrice !== null) {
      return { price: round3(input.salePrice).toString(), source: 'RETAIL' };
    }

    return { price: null, source: null };
  };

  const requested = fromList(input.priceListId);
  if (requested.price !== null || input.priceListId === input.retailPriceListId) return requested;

  const retail = fromList(input.retailPriceListId);
  return retail.price === null ? retail : { ...retail, source: 'RETAIL' };
}
