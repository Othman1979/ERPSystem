import { Decimal } from '../../common/decimal/decimal.utils.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { CustomerTaxTreatment, Prisma } from '../../generated/prisma/client.js';

export const ZERO_RATED_TAX_CATEGORY_CODE = 'ZERO_RATED_O';

export interface CustomerTaxParty {
  taxTreatment: CustomerTaxTreatment;
  taxNumber?: string | null;
  taxExemptionRef?: string | null;
  taxExemptionExpiresAt?: Date | string | null;
}

export function isZeroRatedTreatment(treatment: CustomerTaxTreatment): boolean {
  return treatment !== 'STANDARD';
}

function invalidTaxDocuments(message: string): DomainError {
  return new DomainError(ErrorCode.CUSTOMER_TAX_EXEMPTION_INVALID, message);
}

export function assertCustomerTaxPartyRequirements(party: CustomerTaxParty): void {
  if (party.taxTreatment === 'EXEMPT_ENTITY' && !party.taxExemptionRef?.trim()) {
    throw invalidTaxDocuments('An exemption reference is required for an exempt entity');
  }
  if (party.taxTreatment === 'DEVELOPMENT_ZONE') {
    if (!party.taxNumber || !/^\d+$/.test(party.taxNumber)) {
      throw invalidTaxDocuments('A digit-only tax number is required for a development-zone customer');
    }
    if (!party.taxExemptionRef?.trim() || !party.taxExemptionExpiresAt) {
      throw invalidTaxDocuments('A valid exemption letter is required for a development-zone customer');
    }
  }
}

const dateKey = (value: Date | string) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);

export function assertCustomerTaxDocuments(party: CustomerTaxParty, documentDate: Date): void {
  assertCustomerTaxPartyRequirements(party);
  if (!isZeroRatedTreatment(party.taxTreatment) || !party.taxExemptionExpiresAt) return;
  if (dateKey(party.taxExemptionExpiresAt) < dateKey(documentDate)) {
    throw invalidTaxDocuments('The customer exemption letter expired before the document date');
  }
}

export function assertCustomerTaxPartyType(
  partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
  treatment: CustomerTaxTreatment,
): void {
  if (partyType === 'SUPPLIER' && isZeroRatedTreatment(treatment)) {
    throw new DomainError(ErrorCode.VALIDATION, 'Only customers can have a non-standard tax treatment');
  }
}

export async function ensureZeroRatedCategory(
  db: Pick<Prisma.TransactionClient, 'taxCategory'>,
  tenantId: bigint,
) {
  return db.taxCategory.upsert({
    where: { tenantId_code: { tenantId, code: ZERO_RATED_TAX_CATEGORY_CODE } },
    create: {
      tenantId,
      code: ZERO_RATED_TAX_CATEGORY_CODE,
      nameAr: 'صفرية (تصدير وجهات معفاة)',
      nameEn: 'Zero-rated (export / exempt entities)',
      rate: new Decimal(0),
      einvoiceCode: 'O',
      isDefault: false,
    },
    update: {
      rate: new Decimal(0),
      einvoiceCode: 'O',
      isActive: true,
      isDefault: false,
    },
  });
}
