import { describe, expect, it } from 'vitest';
import { partyCreateBody, partyUpdateBody, type PartyFormValues } from './partyPayload';

/** An edit with every optional field emptied the way its control empties it. */
const emptied: PartyFormValues = {
  code: 'C1',
  nameAr: 'عميل',
  nameEn: '',
  partyType: 'CUSTOMER',
  taxTreatment: 'STANDARD',
  taxExemptionRef: '',
  taxExemptionExpiresAt: '',
  taxNumber: '',
  nationalId: undefined,
  nationalIdKind: 'NIN',
  phone: '',
  creditLimit: null,
  paymentTermsDays: null,
  isCashCustomer: false,
  isActive: true,
};

const sent = (body: object) => JSON.parse(JSON.stringify(body)) as Record<string, unknown>;

describe('party form bodies', () => {
  it('an edit sends the editable code and every emptied optional field as null', () => {
    expect(sent(partyUpdateBody(emptied))).toEqual({
      code: 'C1',
      nameAr: 'عميل',
      nameEn: null,
      defaultPriceListId: null,
      partyType: 'CUSTOMER',
      taxTreatment: 'STANDARD',
      supplierTaxTreatment: 'STANDARD',
      taxExemptionRef: null,
      taxExemptionExpiresAt: null,
      taxNumber: null,
      nationalId: null,
      nationalIdKind: 'NIN',
      phone: null,
      creditLimit: null,
      paymentTermsDays: null,
      isCashCustomer: false,
      isActive: true,
    });
  });

  it('an edit keeps filled values, including 0 days of terms', () => {
    const body = sent(partyUpdateBody({ ...emptied, nameEn: 'Customer', creditLimit: '500.000', paymentTermsDays: 0 }));
    expect(body).toMatchObject({ nameEn: 'Customer', creditLimit: '500.000', paymentTermsDays: 0 });
  });

  it('a create sends the code and leaves empty optional fields out', () => {
    expect(sent(partyCreateBody(emptied))).toEqual({
      code: 'C1',
      nameAr: 'عميل',
      partyType: 'CUSTOMER',
      taxTreatment: 'STANDARD',
      supplierTaxTreatment: 'STANDARD',
      nationalIdKind: 'NIN',
      isCashCustomer: false,
      isActive: true,
    });
  });

  it('an exemption customer sends the treatment, reference and expiry', () => {
    const body = sent(partyUpdateBody({
      ...emptied,
      taxTreatment: 'DEVELOPMENT_ZONE',
      taxNumber: '123456',
      taxExemptionRef: 'EX-1',
      taxExemptionExpiresAt: '2027-12-31',
    }));
    expect(body).toMatchObject({
      taxTreatment: 'DEVELOPMENT_ZONE',
      taxExemptionRef: 'EX-1',
      taxExemptionExpiresAt: '2027-12-31',
      taxNumber: '123456',
    });
  });

  it('keeps independent customer and supplier treatments for BOTH parties', () => {
    const body = sent(partyUpdateBody({
      ...emptied,
      partyType: 'BOTH',
      taxTreatment: 'EXPORT',
      supplierTaxTreatment: 'EXEMPT',
    }));
    expect(body).toMatchObject({ taxTreatment: 'EXPORT', supplierTaxTreatment: 'EXEMPT' });
  });

  it('resets hidden treatment fields in payloads after changing party type', () => {
    const supplier = sent(partyUpdateBody({
      ...emptied,
      partyType: 'SUPPLIER',
      taxTreatment: 'EXPORT',
      supplierTaxTreatment: 'ZERO_RATED',
    }));
    const customer = sent(partyCreateBody({
      ...emptied,
      partyType: 'CUSTOMER',
      supplierTaxTreatment: 'EXEMPT',
    }));
    expect(supplier).toMatchObject({ taxTreatment: 'STANDARD', supplierTaxTreatment: 'ZERO_RATED' });
    expect(customer).toMatchObject({ taxTreatment: 'STANDARD', supplierTaxTreatment: 'STANDARD' });
  });
});
