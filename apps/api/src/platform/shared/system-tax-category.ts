import { Decimal } from '../../common/decimal/decimal.utils.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Prisma } from '../../generated/prisma/client.js';

export async function ensureZeroRateSystemTaxCategory(
  db: Pick<Prisma.TransactionClient, 'taxCategory'>,
  tenantId: bigint,
  code: string,
  data: Prisma.TaxCategoryUncheckedCreateInput,
) {
  const where = { tenantId_code: { tenantId, code } };
  let category = await db.taxCategory.findUnique({ where });

  if (!category) {
    try {
      category = await db.taxCategory.create({ data });
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'P2002') {
        throw error;
      }
      category = await db.taxCategory.findUnique({ where });
      if (!category) throw error;
    }
  }

  if (
    !category.isActive ||
    !new Decimal(category.rate.toString()).isZero() ||
    category.isDefault ||
    category.einvoiceCode !== data.einvoiceCode
  ) {
    throw new DomainError(
      ErrorCode.VALIDATION,
      `System tax category ${code} must be active, zero-rate, non-default, and use the expected e-invoice code`,
    );
  }
  return category;
}
