import { describe, expect, it } from 'vitest';
import type { SalesInvoiceDetailDto } from '@erp/api-client';
import { salesInvoiceBody, salesInvoiceEnteredQty, salesInvoiceFormDefaults, type SalesInvoiceForm } from './invoicePayload';

const savedInvoice = {
  id: '61',
  description: 'Delivered on site',
  paymentType: 'CASH',
  cashAccountId: '88',
  invoiceDiscountPct: '10',
  invoiceDiscountAmount: '0.000',
} as unknown as SalesInvoiceDetailDto;

const form: SalesInvoiceForm = {
  invoiceDate: '2025-01-09',
  customerId: '5',
  warehouseId: '3',
  paymentType: 'CASH',
  cashAccountId: '88',
  invoiceDiscountType: 'PERCENT',
  invoiceDiscountValue: '10',
  lines: [{ itemId: 'i1', qty: '2', price: '12.500', discountPct: null }],
};

describe('sales invoice defaults', () => {
  it('reopens a carton quantity in its entered unit instead of its base-unit quantity', () => {
    const enteredQty = salesInvoiceEnteredQty({ itemUnitId: 'item-unit-12', qty: '3', qtyBase: '36' });
    expect(salesInvoiceEnteredQty({ itemUnitId: null, qty: '36', qtyBase: '36' })).toBe('36');
    const body = salesInvoiceBody({
      ...form,
      lines: [{ itemId: 'i1', itemUnitId: 'item-unit-12', qty: enteredQty, price: '1.000' }],
    });
    expect(body.lines).toEqual([
      { itemId: 'i1', itemUnitId: 'item-unit-12', qty: '3', unitPrice: '1.000' },
    ]);
  });

  it('starts a new invoice as CREDIT with no cash account', () => {
    expect(salesInvoiceFormDefaults(undefined)).toEqual({
      paymentType: 'CREDIT',
      cashAccountId: undefined,
      costCenterId: undefined,
      invoiceDiscountType: 'AMOUNT',
      invoiceDiscountValue: undefined,
    });
  });

  it('carries the cash account of a saved CASH invoice', () => {
    expect(salesInvoiceFormDefaults(savedInvoice)).toEqual({
      paymentType: 'CASH',
      cashAccountId: '88',
      costCenterId: undefined,
      invoiceDiscountType: 'PERCENT',
      invoiceDiscountValue: '10',
    });
  });

  it('carries the cost centre of a saved invoice', () => {
    const withCentre = { ...savedInvoice, costCenterId: '42' } as unknown as SalesInvoiceDetailDto;
    expect(salesInvoiceFormDefaults(withCentre).costCenterId).toBe('42');
  });

  it('restores the saved invoice discount percentage', () => {
    expect(salesInvoiceFormDefaults(savedInvoice)).toMatchObject({
      invoiceDiscountType: 'PERCENT',
      invoiceDiscountValue: '10',
    });
  });
});

describe('sales invoice body', () => {
  it('sends the cash account of an edited CASH invoice, from its defaults', () => {
    const defaults = salesInvoiceFormDefaults(savedInvoice);
    const body = salesInvoiceBody({ ...form, paymentType: defaults.paymentType, cashAccountId: defaults.cashAccountId }, savedInvoice);
    expect(body.paymentType).toBe('CASH');
    expect(body.cashAccountId).toBe('88');
  });

  it('drops the cash account of a CREDIT invoice', () => {
    expect(salesInvoiceBody({ ...form, paymentType: 'CREDIT' }).cashAccountId).toBeUndefined();
  });

  it('sends the cost centre when one is chosen', () => {
    expect(salesInvoiceBody({ ...form, costCenterId: '42' }).costCenterId).toBe('42');
  });

  it('sends only the selected invoice discount input', () => {
    const percent = salesInvoiceBody(form);
    expect(percent.invoiceDiscountPct).toBe('10');
    expect(percent.invoiceDiscountAmount).toBeUndefined();

    const fixed = salesInvoiceBody({ ...form, invoiceDiscountType: 'AMOUNT', invoiceDiscountValue: '3.250' });
    expect(fixed.invoiceDiscountAmount).toBe('3.250');
    expect(fixed.invoiceDiscountPct).toBeUndefined();
  });

  it('leaves the cost centre out of the body when none is chosen', () => {
    const body = JSON.parse(JSON.stringify(salesInvoiceBody({ ...form, costCenterId: '' }))) as Record<string, unknown>;
    expect(body).not.toHaveProperty('costCenterId');
  });

  it('passes the description through from the loaded invoice', () => {
    expect(salesInvoiceBody(form, savedInvoice).description).toBe('Delivered on site');
  });

  it('sends no description for a new invoice', () => {
    expect(salesInvoiceBody(form).description).toBeUndefined();
  });

  it('keeps only the lines that have an item and a quantity, priced as unitPrice', () => {
    const body = salesInvoiceBody({
      ...form,
      lines: [
        { itemId: 'i1', qty: '2', price: '12.500', discountPct: '10' },
        { itemId: undefined, qty: '3', price: '1.000' },
        { itemId: 'i2', qty: '', price: '1.000' },
        { itemId: 'i3', qty: '1', price: null, discountPct: null },
      ],
    });
    expect(body.lines).toEqual([
      { itemId: 'i1', qty: '2', unitPrice: '12.500', discountPct: '10' },
      { itemId: 'i3', qty: '1', unitPrice: '0', discountPct: undefined },
    ]);
  });
});
