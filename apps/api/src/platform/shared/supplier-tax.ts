import { Decimal } from '../../common/decimal/decimal.utils.js';
import type { Prisma, SupplierTaxTreatment } from '../../generated/prisma/client.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { ensureZeroRatedCategory } from './customer-tax.js';

export const EXEMPT_PURCHASE_TAX_CATEGORY_CODE = 'EXEMPT_PURCHASE';

export function isZeroTaxSupplier(treatment: SupplierTaxTreatment): boolean {
  return treatment !== 'STANDARD';
}

export function assertSupplierTaxPartyType(
  partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
  treatment: SupplierTaxTreatment,
): void {
  if (partyType === 'CUSTOMER' && isZeroTaxSupplier(treatment)) {
    throw new DomainError(ErrorCode.VALIDATION, 'Only suppliers can have a non-standard supplier tax treatment');
  }
}

export async function ensureSupplierTaxCategory(
  db: Pick<Prisma.TransactionClient, 'taxCategory'>,
  tenantId: bigint,
  treatment: SupplierTaxTreatment,
) {
  if (treatment === 'STANDARD') return null;
  if (treatment === 'ZERO_RATED') return ensureZeroRatedCategory(db, tenantId);
  return db.taxCategory.upsert({
    where: { tenantId_code: { tenantId, code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE } },
    create: {
      tenantId,
      code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE,
      nameAr: 'معفاة / مورد غير مسجل',
      nameEn: 'Exempt / unregistered supplier',
      rate: new Decimal(0),
      einvoiceCode: 'Z',
      isDefault: false,
    },
    update: {
      rate: new Decimal(0),
      einvoiceCode: 'Z',
      isActive: true,
      isDefault: false,
    },
  });
}
