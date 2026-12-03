import { jest } from '@jest/globals';
import { SupplierTaxTreatment } from '../../generated/prisma/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DomainError } from '../../common/errors/domain.error.js';
import {
  assertSupplierTaxPartyType,
  ensureSupplierTaxCategory,
  EXEMPT_PURCHASE_TAX_CATEGORY_CODE,
  isZeroTaxSupplier,
} from './supplier-tax.js';

describe('supplier tax treatment', () => {
  it('treats every non-standard supplier treatment as zero tax', () => {
    expect(isZeroTaxSupplier(SupplierTaxTreatment.STANDARD)).toBe(false);
    expect(isZeroTaxSupplier(SupplierTaxTreatment.ZERO_RATED)).toBe(true);
    expect(isZeroTaxSupplier(SupplierTaxTreatment.EXEMPT)).toBe(true);
  });

  it('rejects non-standard supplier treatment on customer-only parties', () => {
    expect(() => assertSupplierTaxPartyType('CUSTOMER', SupplierTaxTreatment.EXEMPT)).toThrow(DomainError);
    expect(() => assertSupplierTaxPartyType('BOTH', SupplierTaxTreatment.EXEMPT)).not.toThrow();
    expect(() => assertSupplierTaxPartyType('SUPPLIER', SupplierTaxTreatment.EXEMPT)).not.toThrow();
  });

  it('uses the existing zero-rated category for zero-rated suppliers', async () => {
    const upsert = jest.fn<(...args: unknown[]) => Promise<{ id: bigint }>>().mockResolvedValue({ id: 1n });
    const db = { taxCategory: { upsert } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.ZERO_RATED);

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_code: { tenantId: 7n, code: 'ZERO_RATED_O' } },
    }));
  });

  it('upserts a zero-rate exempt purchase category', async () => {
    const upsert = jest.fn<(...args: unknown[]) => Promise<{ id: bigint }>>().mockResolvedValue({ id: 1n });
    const db = { taxCategory: { upsert } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.EXEMPT);

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_code: { tenantId: 7n, code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE } },
      create: expect.objectContaining({
        tenantId: 7n,
        code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE,
        nameAr: 'معفاة / مورد غير مسجل',
        nameEn: 'Exempt / unregistered supplier',
        rate: expect.objectContaining({ isZero: expect.any(Function) }),
        einvoiceCode: 'Z',
        isDefault: false,
      }),
      update: expect.objectContaining({ rate: expect.objectContaining({ isZero: expect.any(Function) }), isActive: true }),
    }));
  });

  it('does not assign a tax category to a standard supplier', async () => {
    const upsert = jest.fn<(...args: unknown[]) => Promise<{ id: bigint }>>();
    const db = { taxCategory: { upsert } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await expect(ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.STANDARD)).resolves.toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });
});
