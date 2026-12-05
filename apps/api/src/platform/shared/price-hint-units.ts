import { Decimal, round6 } from '../../common/decimal/decimal.utils.js';

export function convertPriceHintToUnit(
  netAmount: Decimal | string,
  taxAmount: Decimal | string,
  qtyBase: Decimal | string,
  factorToBase: Decimal,
): { unitPrice: string; unitPriceInclTax: string } {
  const quantity = new Decimal(qtyBase);
  return {
    unitPrice: round6(new Decimal(netAmount).div(quantity).mul(factorToBase)).toString(),
    unitPriceInclTax: round6(new Decimal(netAmount).plus(taxAmount).div(quantity).mul(factorToBase)).toString(),
  };
}
