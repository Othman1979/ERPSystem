import { jest } from '@jest/globals';
import { SupplierTaxTreatment } from '../../generated/prisma/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { Decimal } from '../../common/decimal/decimal.utils.js';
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
    const findUnique = jest.fn<(...args: unknown[]) => Promise<null>>().mockResolvedValue(null);
    const create = jest.fn<(...args: unknown[]) => Promise<{ id: bigint; rate: Decimal; isActive: boolean }>>().mockResolvedValue({
      id: 1n,
      rate: new Decimal(0),
      isActive: true,
    });
    const db = { taxCategory: { findUnique, create } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.ZERO_RATED);

    expect(findUnique).toHaveBeenCalledWith({ where: { tenantId_code: { tenantId: 7n, code: 'ZERO_RATED_O' } } });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 7n,
        code: 'ZERO_RATED_O',
        rate: expect.objectContaining({ isZero: expect.any(Function) }),
        einvoiceCode: 'O',
      }),
    });
  });

  it('creates a zero-rate exempt purchase category when missing', async () => {
    const findUnique = jest.fn<(...args: unknown[]) => Promise<null>>().mockResolvedValue(null);
    const create = jest.fn<(...args: unknown[]) => Promise<{ id: bigint; rate: Decimal; isActive: boolean }>>().mockResolvedValue({
      id: 1n,
      rate: new Decimal(0),
      isActive: true,
    });
    const db = { taxCategory: { findUnique, create } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.EXEMPT);

    expect(findUnique).toHaveBeenCalledWith({
      where: { tenantId_code: { tenantId: 7n, code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE } },
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 7n,
        code: EXEMPT_PURCHASE_TAX_CATEGORY_CODE,
        nameAr: 'معفاة / مورد غير مسجل',
        nameEn: 'Exempt / unregistered supplier',
        rate: expect.objectContaining({ isZero: expect.any(Function) }),
        einvoiceCode: 'Z',
        isDefault: false,
      }),
    });
  });

  it('rejects a pre-existing EXEMPT_PURCHASE category with a custom rate without changing it', async () => {
    const category = { id: 9n, rate: new Decimal(7), isActive: true };
    const findUnique = jest.fn<(...args: unknown[]) => Promise<typeof category>>().mockResolvedValue(category);
    const create = jest.fn<(...args: unknown[]) => Promise<typeof category>>();
    const db = { taxCategory: { findUnique, create } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await expect(ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.EXEMPT)).rejects.toBeInstanceOf(DomainError);

    expect(category.rate.toString()).toBe('7');
    expect(create).not.toHaveBeenCalled();
  });

  it('does not assign a tax category to a standard supplier', async () => {
    const findUnique = jest.fn<(...args: unknown[]) => Promise<null>>();
    const create = jest.fn<(...args: unknown[]) => Promise<{ id: bigint; rate: Decimal; isActive: boolean }>>();
    const db = { taxCategory: { findUnique, create } } as unknown as Pick<Prisma.TransactionClient, 'taxCategory'>;

    await expect(ensureSupplierTaxCategory(db, 7n, SupplierTaxTreatment.STANDARD)).resolves.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
