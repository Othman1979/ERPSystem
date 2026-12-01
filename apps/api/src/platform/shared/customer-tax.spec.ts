import { DomainError } from '../../common/errors/domain.error.js';
import { CustomerTaxTreatment } from '../../generated/prisma/client.js';
import {
  assertCustomerTaxDocuments,
  assertCustomerTaxPartyRequirements,
  assertCustomerTaxPartyType,
  isZeroRatedTreatment,
} from './customer-tax.js';

describe('customer tax treatment', () => {
  it.each([
    CustomerTaxTreatment.EXEMPT_ENTITY,
    CustomerTaxTreatment.DEVELOPMENT_ZONE,
    CustomerTaxTreatment.EXPORT,
  ])('treats %s as zero-rated', (treatment) => {
    expect(isZeroRatedTreatment(treatment)).toBe(true);
  });

  it('does not treat STANDARD as zero-rated', () => {
    expect(isZeroRatedTreatment(CustomerTaxTreatment.STANDARD)).toBe(false);
  });

  it('requires exemption documentation for exempt entities', () => {
    expect(() => assertCustomerTaxPartyRequirements({ taxTreatment: CustomerTaxTreatment.EXEMPT_ENTITY }))
      .toThrow(DomainError);
    expect(() => assertCustomerTaxPartyRequirements({
      taxTreatment: CustomerTaxTreatment.EXEMPT_ENTITY,
      taxExemptionRef: 'EX-1',
    })).not.toThrow();
  });

  it('requires a numeric tax number, reference and expiry for development-zone customers', () => {
    expect(() => assertCustomerTaxPartyRequirements({
      taxTreatment: CustomerTaxTreatment.DEVELOPMENT_ZONE,
      taxNumber: '12A',
      taxExemptionRef: 'EX-1',
      taxExemptionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
    })).toThrow(DomainError);
    expect(() => assertCustomerTaxPartyRequirements({
      taxTreatment: CustomerTaxTreatment.DEVELOPMENT_ZONE,
      taxNumber: '123',
      taxExemptionRef: 'EX-1',
      taxExemptionExpiresAt: new Date('2027-01-01T00:00:00.000Z'),
    })).not.toThrow();
  });

  it('checks expiry against the document date', () => {
    const party = {
      taxTreatment: CustomerTaxTreatment.EXEMPT_ENTITY,
      taxExemptionRef: 'EX-1',
      taxExemptionExpiresAt: new Date('2026-12-31T00:00:00.000Z'),
    };
    expect(() => assertCustomerTaxDocuments(party, new Date('2026-12-31T00:00:00.000Z'))).not.toThrow();
    expect(() => assertCustomerTaxDocuments(party, new Date('2027-01-01T00:00:00.000Z'))).toThrow(DomainError);
  });

  it('rejects non-standard treatment on supplier-only parties', () => {
    expect(() => assertCustomerTaxPartyType('SUPPLIER', CustomerTaxTreatment.EXPORT)).toThrow(DomainError);
    expect(() => assertCustomerTaxPartyType('BOTH', CustomerTaxTreatment.EXPORT)).not.toThrow();
  });
});
