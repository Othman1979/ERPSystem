/**
 * Phase 34 supplier-tax acceptance scenarios on real MariaDB.
 */
import 'dotenv/config';
import { Decimal } from 'decimal.js';
import { bootApi, kit, m3, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const RUN = Date.now().toString(36);

let boot: Booted;
let h: ReturnType<typeof kit>;
let ownerA = '';
let ownerB = '';
let tenantA = 0n;
let warehouseA = '';
let warehouseB = '';
let itemA = '';
let itemB = '';
let tax16A = '';
let tax16B = '';
let standardSupplier = '';
let zeroSupplier = '';
let exemptSupplier = '';
let staleSupplier = '';
let purchaseOrderSupplier = '';
let tenantBSupplier = '';
let zeroCategoryA = '';
let exemptCategoryA = '';
let inputTaxCode = '';
let invoiceIds: { standard: string; zero: string; exempt: string } | undefined;
const PASSCODE = PASS;

type Invoice = {
  id: string;
  supplierTaxTreatment: string;
  netTotal: string;
  taxTotal: string;
  grandTotal: string;
  journalEntryId?: string;
  lines: { id: string; taxRate: string; taxCategoryId: string; unitCost: string }[];
};

const register = async (tenantName: string, email: string) =>
  h.ok(
    await h.api().post('/api/v1/auth/register').send({
      tenantName,
      ownerName: 'Supplier Tax Owner',
      email,
      password: PASSCODE,
    }),
    201,
    `register ${tenantName}`,
  ) as { accessToken: string };

const createParty = async (token: string, code: string, supplierTaxTreatment = 'STANDARD', partyType = 'SUPPLIER') =>
  h.ok(
    await h.api().post('/api/v1/parties').set(h.auth(token)).send({
      code,
      nameAr: code,
      partyType,
      supplierTaxTreatment,
    }),
    201,
    `create ${code}`,
  ) as { id: string };

const createInvoice = async (
  token: string,
  supplierId: string,
  itemId: string,
  warehouseId: string,
  date: string,
  qty = '1',
  taxCategoryId = tax16A,
) =>
  h.ok(
    await h.api().post('/api/v1/purchase-invoices').set(h.auth(token)).send({
      invoiceDate: date,
      supplierId,
      warehouseId,
      paymentType: 'CREDIT',
      lines: [{ itemId, qty, unitCost: '10.000', taxCategoryId }],
    }),
    201,
    'create purchase invoice',
  ) as Invoice;

const postInvoice = async (token: string, id: string) =>
  h.ok(await h.act(token, `purchase-invoices/${id}/post`), 201, 'post purchase invoice') as Invoice;

async function journalLines(token: string, entryId: string): Promise<string[]> {
  const entry = h.ok(await h.get(token, `journal-entries/${entryId}`), 200, 'journal entry');
  return (entry.lines as { account: { code: string }; debit: string; credit: string }[])
    .map((line) => `${line.account.code} ${new Decimal(line.debit).gt(0) ? `Dr ${m3(line.debit)}` : `Cr ${m3(line.credit)}`}`)
    .sort();
}

async function verify(token: string): Promise<void> {
  expect(h.ok(await h.get(token, 'stock/verify'), 200, 'stock verify')).toMatchObject({ mismatches: [] });
  const trialBalance = h.ok(await h.get(token, 'reports/trial-balance'), 200, 'trial balance') as { balanced: boolean };
  expect(trialBalance.balanced).toBe(true);
}

beforeAll(async () => {
  boot = await bootApi(3626);
  h = kit(boot.base, `st-${RUN}`);

  const a = await register(`SupplierTaxA ${RUN}`, `supplier-tax-a-${RUN}@test.dev`);
  ownerA = a.accessToken;
  [{ id: tenantA }] = (await boot.db.query('SELECT id FROM tenants WHERE name = ?', [`SupplierTaxA ${RUN}`])) as { id: bigint }[];
  expect((await h.api().post('/api/v1/fiscal-years').set(h.auth(ownerA)).send({
    code: '2025',
    startDate: '2025-01-01',
    endDate: '2025-12-31',
  })).status).toBe(201);
  warehouseA = (await h.api().post('/api/v1/warehouses').set(h.auth(ownerA)).send({ code: 'A-W', nameAr: 'A-W' })).body.id;
  const unitsA = (await h.get(ownerA, 'units')).body as { id: string; code: string }[];
  const pcsA = unitsA.find((unit) => unit.code === 'PCS')!.id;
  const taxesA = (await h.get(ownerA, 'tax-categories')).body as { id: string; rate: string }[];
  tax16A = taxesA.find((tax) => new Decimal(tax.rate).eq(16))!.id;
  itemA = (await h.api().post('/api/v1/items').set(h.auth(ownerA)).send({
    code: 'A-ITEM',
    nameAr: 'A-ITEM',
    baseUnitId: pcsA,
    taxCategoryId: tax16A,
  })).body.id;
  standardSupplier = (await createParty(ownerA, 'A-STD')).id;
  zeroSupplier = (await createParty(ownerA, 'A-ZERO', 'ZERO_RATED')).id;
  exemptSupplier = (await createParty(ownerA, 'A-EXEMPT', 'EXEMPT')).id;
  staleSupplier = (await createParty(ownerA, 'A-STALE', 'ZERO_RATED')).id;
  purchaseOrderSupplier = (await createParty(ownerA, 'A-PO', 'ZERO_RATED')).id;
  const mappings = (await boot.db.query(
    'SELECT a.code FROM account_mappings m JOIN accounts a ON a.id = m.account_id WHERE m.tenant_id = ? AND m.mapping_key = ?',
    [tenantA, 'INPUT_TAX'],
  )) as { code: string }[];
  inputTaxCode = mappings[0].code;
  expect((await h.api().patch('/api/v1/company').set(h.auth(ownerA)).send({ procurementLevel: 'MEDIUM' })).status).toBe(200);

  const b = await register(`SupplierTaxB ${RUN}`, `supplier-tax-b-${RUN}@test.dev`);
  ownerB = b.accessToken;
  expect((await h.api().post('/api/v1/fiscal-years').set(h.auth(ownerB)).send({
    code: '2025',
    startDate: '2025-01-01',
    endDate: '2025-12-31',
  })).status).toBe(201);
  warehouseB = (await h.api().post('/api/v1/warehouses').set(h.auth(ownerB)).send({ code: 'B-W', nameAr: 'B-W' })).body.id;
  const unitsB = (await h.get(ownerB, 'units')).body as { id: string; code: string }[];
  const pcsB = unitsB.find((unit) => unit.code === 'PCS')!.id;
  tax16B = ((await h.get(ownerB, 'tax-categories')).body as { id: string; rate: string }[]).find((tax) =>
    new Decimal(tax.rate).eq(16),
  )!.id;
  itemB = (await h.api().post('/api/v1/items').set(h.auth(ownerB)).send({
    code: 'B-ITEM',
    nameAr: 'B-ITEM',
    baseUnitId: pcsB,
    taxCategoryId: tax16B,
  })).body.id;
  tenantBSupplier = (await createParty(ownerB, 'B-EXEMPT', 'EXEMPT')).id;
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
});

describe('Phase 34 supplier tax treatment', () => {
  it('forces system categories and zero tax, while STANDARD remains unchanged', async () => {
    const standardDraft = await createInvoice(ownerA, standardSupplier, itemA, warehouseA, '2025-02-01');
    const standard = await postInvoice(ownerA, standardDraft.id);
    expect(standard.supplierTaxTreatment).toBe('STANDARD');
    expect([m3(standard.netTotal), m3(standard.taxTotal), m3(standard.grandTotal)]).toEqual(['10.000', '1.600', '11.600']);
    expect(await journalLines(ownerA, standard.journalEntryId!)).toContain(`${inputTaxCode} Dr 1.600`);

    const zeroDraft = await createInvoice(ownerA, zeroSupplier, itemA, warehouseA, '2025-02-02', '2');
    const zero = await postInvoice(ownerA, zeroDraft.id);
    expect(zero.supplierTaxTreatment).toBe('ZERO_RATED');
    expect([m3(zero.netTotal), m3(zero.taxTotal), m3(zero.grandTotal), m3(zero.lines[0].taxRate)]).toEqual([
      '20.000',
      '0.000',
      '20.000',
      '0.000',
    ]);
    const afterZero = (await h.get(ownerA, 'tax-categories')).body as { id: string; code: string; rate: string }[];
    zeroCategoryA = afterZero.find((category) => category.code === 'ZERO_RATED_O')!.id;
    expect(zero.lines[0].taxCategoryId).toBe(zeroCategoryA);
    expect(await journalLines(ownerA, zero.journalEntryId!)).not.toContain(`${inputTaxCode} Dr 0.000`);
    expect(await journalLines(ownerA, zero.journalEntryId!)).not.toContain(`${inputTaxCode} Dr 1.600`);

    const exemptDraft = await createInvoice(ownerA, exemptSupplier, itemA, warehouseA, '2025-02-03', '3');
    const exempt = await postInvoice(ownerA, exemptDraft.id);
    expect(exempt.supplierTaxTreatment).toBe('EXEMPT');
    expect([m3(exempt.netTotal), m3(exempt.taxTotal), m3(exempt.grandTotal), m3(exempt.lines[0].taxRate)]).toEqual([
      '30.000',
      '0.000',
      '30.000',
      '0.000',
    ]);
    const afterExempt = (await h.get(ownerA, 'tax-categories')).body as { id: string; code: string; rate: string; einvoiceCode: string | null }[];
    const exemptCategory = afterExempt.find((category) => category.code === 'EXEMPT_PURCHASE')!;
    exemptCategoryA = exemptCategory.id;
    expect(exemptCategory).toMatchObject({ rate: '0', einvoiceCode: 'Z' });
    expect(exempt.lines[0].taxCategoryId).toBe(exemptCategoryA);
    expect(await journalLines(ownerA, exempt.journalEntryId!)).not.toContain(`${inputTaxCode} Dr 0.000`);
    invoiceIds = { standard: standard.id, zero: zero.id, exempt: exempt.id };
    await verify(ownerA);
  });

  it('rejects CUSTOMER supplier treatment, detects stale snapshots, and re-resolves PO billing', async () => {
    const rejected = await h.api().post('/api/v1/parties').set(h.auth(ownerA)).send({
      code: 'A-BAD-CUSTOMER',
      nameAr: 'A-BAD-CUSTOMER',
      partyType: 'CUSTOMER',
      supplierTaxTreatment: 'ZERO_RATED',
    });
    expect([rejected.status, rejected.body.error.code]).toEqual([400, 'VALIDATION']);
    const both = (await createParty(ownerA, 'A-BOTH', 'EXEMPT', 'BOTH')).id;
    const changedType = await h.api().put(`/api/v1/parties/${both}`).set(h.auth(ownerA)).send({ partyType: 'CUSTOMER' });
    expect([changedType.status, changedType.body.error.code]).toEqual([400, 'VALIDATION']);

    const staleDraft = await createInvoice(ownerA, staleSupplier, itemA, warehouseA, '2025-02-04');
    expect((await h.api().put(`/api/v1/parties/${staleSupplier}`).set(h.auth(ownerA)).send({
      supplierTaxTreatment: 'EXEMPT',
    })).status).toBe(200);
    const stalePost = await h.act(ownerA, `purchase-invoices/${staleDraft.id}/post`);
    expect([stalePost.status, stalePost.body.error.code]).toEqual([409, 'SUPPLIER_TAX_TREATMENT_CHANGED']);

    const order = h.ok(await h.api().post('/api/v1/purchase-orders').set(h.auth(ownerA)).send({
      orderDate: '2025-02-10',
      supplierId: purchaseOrderSupplier,
      warehouseId: warehouseA,
      lines: [{ itemId: itemA, qty: '1', unitPrice: '10.000' }],
    }), 201, 'create purchase order') as { id: string; supplierTaxTreatment: string; lines: { id: string }[] };
    expect(order.supplierTaxTreatment).toBe('ZERO_RATED');
    h.ok(await h.act(ownerA, `purchase-orders/${order.id}/submit`), 201, 'submit purchase order');
    h.ok(await h.act(ownerA, `purchase-orders/${order.id}/approve`), 201, 'approve purchase order');
    const grn = h.ok(await h.act(ownerA, `purchase-orders/${order.id}/receive`, {
      noteDate: '2025-02-11',
      lines: [{ poLineId: order.lines[0].id, qty: '1' }],
    }), 201, 'receive purchase order') as { lines: { id: string }[] };
    expect((await h.api().put(`/api/v1/parties/${purchaseOrderSupplier}`).set(h.auth(ownerA)).send({
      supplierTaxTreatment: 'EXEMPT',
    })).status).toBe(200);
    const bill = h.ok(await h.act(ownerA, `purchase-orders/${order.id}/bill`, {
      invoiceDate: '2025-02-12',
      paymentType: 'CREDIT',
      lines: [{ grnLineId: grn.lines[0].id, qty: '1', unitCost: '10.000' }],
    }), 201, 'bill purchase order') as Invoice;
    expect(bill.supplierTaxTreatment).toBe('EXEMPT');
    expect(m3(bill.lines[0].taxRate)).toBe('0.000');
    expect(bill.lines[0].taxCategoryId).toBe(exemptCategoryA);
    await postInvoice(ownerA, bill.id);
    await verify(ownerA);
  });

  it('re-resolves PO tax categories and net prices when supplier treatment changes', async () => {
    expect((await h.api().patch('/api/v1/company').set(h.auth(ownerA)).send({ pricesIncludeTax: true })).status).toBe(200);
    const exemptOrder = h.ok(await h.api().post('/api/v1/purchase-orders').set(h.auth(ownerA)).send({
      orderDate: '2025-02-12',
      supplierId: exemptSupplier,
      warehouseId: warehouseA,
      lines: [{ itemId: itemA, qty: '1', unitPrice: '10.000004' }],
    }), 201, 'create exempt purchase order') as { id: string; supplierTaxTreatment: string; lines: { id: string }[] };
    expect(exemptOrder.supplierTaxTreatment).toBe('EXEMPT');
    h.ok(await h.act(ownerA, `purchase-orders/${exemptOrder.id}/submit`), 201, 'submit exempt purchase order');
    h.ok(await h.act(ownerA, `purchase-orders/${exemptOrder.id}/approve`), 201, 'approve exempt purchase order');
    const exemptGrn = h.ok(await h.act(ownerA, `purchase-orders/${exemptOrder.id}/receive`, {
      noteDate: '2025-02-12',
      lines: [{ poLineId: exemptOrder.lines[0]!.id, qty: '1' }],
    }), 201, 'receive exempt purchase order') as { lines: { id: string }[] };
    expect((await h.api().put(`/api/v1/parties/${exemptSupplier}`).set(h.auth(ownerA)).send({
      supplierTaxTreatment: 'STANDARD',
    })).status).toBe(200);

    const standardBillable = h.ok(
      await h.get(ownerA, `purchase-orders/${exemptOrder.id}/billable`),
      200,
      'standard billable view',
    ) as { lines: { defaultUnitCost: string; taxCategoryId: string; taxRate: string }[] };
    expect(new Decimal(standardBillable.lines[0]!.defaultUnitCost).eq('11.600004')).toBe(true);
    const standardInvoiceNet = new Decimal(standardBillable.lines[0]!.defaultUnitCost).div(1.16);
    expect(standardInvoiceNet.lte('10.000004')).toBe(true);
    expect(new Decimal('10.000004').minus(standardInvoiceNet).lt('0.000001')).toBe(true);
    expect(standardBillable.lines[0]!.taxCategoryId).toBe(tax16A);
    expect(new Decimal(standardBillable.lines[0]!.taxRate).eq(16)).toBe(true);
    const standardBill = h.ok(await h.act(ownerA, `purchase-orders/${exemptOrder.id}/bill`, {
      invoiceDate: '2025-03-03',
      paymentType: 'CREDIT',
      lines: [{ grnLineId: exemptGrn.lines[0]!.id, qty: '1', unitCost: standardBillable.lines[0]!.defaultUnitCost }],
    }), 201, 'bill with current standard supplier treatment') as Invoice & { priceAboveOrderLines: unknown[] };
    expect(standardBill.priceAboveOrderLines).toEqual([]);
    expect([m3(standardBill.netTotal), m3(standardBill.taxTotal), m3(standardBill.grandTotal), standardBill.lines[0]!.taxCategoryId]).toEqual([
      '10.000',
      '1.600',
      '11.600',
      tax16A,
    ]);
    const postedStandardNet = new Decimal(standardBill.lines[0]!.unitCost).div(1.16);
    expect(postedStandardNet.lte('10.000004')).toBe(true);
    expect(new Decimal('10.000004').minus(postedStandardNet).lt('0.000001')).toBe(true);
    const postedStandardBill = await postInvoice(ownerA, standardBill.id);
    expect(await journalLines(ownerA, postedStandardBill.journalEntryId!)).toContain(`${inputTaxCode} Dr 1.600`);

    const standardInclusiveOrder = h.ok(await h.api().post('/api/v1/purchase-orders').set(h.auth(ownerA)).send({
      orderDate: '2025-02-12',
      supplierId: standardSupplier,
      warehouseId: warehouseA,
      lines: [{ itemId: itemA, qty: '1', unitPrice: '11.600005' }],
    }), 201, 'create tax-inclusive standard order') as { id: string; supplierTaxTreatment: string; lines: { id: string }[] };
    expect(standardInclusiveOrder.supplierTaxTreatment).toBe('STANDARD');
    h.ok(await h.act(ownerA, `purchase-orders/${standardInclusiveOrder.id}/submit`), 201, 'submit standard order');
    h.ok(await h.act(ownerA, `purchase-orders/${standardInclusiveOrder.id}/approve`), 201, 'approve standard order');
    const standardGrn = h.ok(await h.act(ownerA, `purchase-orders/${standardInclusiveOrder.id}/receive`, {
      noteDate: '2025-02-12',
      lines: [{ poLineId: standardInclusiveOrder.lines[0]!.id, qty: '1' }],
    }), 201, 'receive standard order') as { lines: { id: string }[] };
    expect((await h.api().put(`/api/v1/parties/${standardSupplier}`).set(h.auth(ownerA)).send({
      supplierTaxTreatment: 'EXEMPT',
    })).status).toBe(200);

    const exemptBillable = h.ok(
      await h.get(ownerA, `purchase-orders/${standardInclusiveOrder.id}/billable`),
      200,
      'exempt billable view',
    ) as { lines: { defaultUnitCost: string; taxCategoryId: string | null; taxRate: string }[] };
    expect(new Decimal(exemptBillable.lines[0]!.defaultUnitCost).eq('10.000004')).toBe(true);
    const exemptInvoiceNet = new Decimal(exemptBillable.lines[0]!.defaultUnitCost);
    const exemptPoNet = new Decimal('11.600005').div(1.16);
    expect(exemptInvoiceNet.lte(exemptPoNet)).toBe(true);
    expect(exemptPoNet.minus(exemptInvoiceNet).lt('0.000001')).toBe(true);
    expect(exemptBillable.lines[0]).toMatchObject({ taxCategoryId: exemptCategoryA, taxRate: '0' });
    const exemptBill = h.ok(await h.act(ownerA, `purchase-orders/${standardInclusiveOrder.id}/bill`, {
      invoiceDate: '2025-03-06',
      paymentType: 'CREDIT',
      lines: [{
        grnLineId: standardGrn.lines[0]!.id,
        qty: '1',
        unitCost: exemptBillable.lines[0]!.defaultUnitCost,
        discountPct: '0',
      }],
    }), 201, 'bill with current exempt supplier treatment') as Invoice & { priceAboveOrderLines: unknown[] };
    expect(exemptBill.priceAboveOrderLines).toEqual([]);
    expect([m3(exemptBill.netTotal), m3(exemptBill.taxTotal), m3(exemptBill.grandTotal), exemptBill.lines[0]!.taxCategoryId]).toEqual([
      '10.000',
      '0.000',
      '10.000',
      exemptCategoryA,
    ]);
    const postedExemptNet = new Decimal(exemptBill.lines[0]!.unitCost);
    expect(postedExemptNet.lte(exemptPoNet)).toBe(true);
    expect(exemptPoNet.minus(postedExemptNet).lt('0.000001')).toBe(true);
    const postedExemptBill = await postInvoice(ownerA, exemptBill.id);
    expect(await journalLines(ownerA, postedExemptBill.journalEntryId!)).not.toContain(`${inputTaxCode} Dr 1.600`);
    expect((await h.api().patch('/api/v1/company').set(h.auth(ownerA)).send({ pricesIncludeTax: false })).status).toBe(200);
    await verify(ownerA);
  });

  it('inherits return treatment, summarizes purchase bases, and isolates tenant data and categories', async () => {
    expect(invoiceIds).toBeDefined();
    const original = h.ok(await h.get(ownerA, `purchase-invoices/${invoiceIds!.zero}`), 200, 'zero-rated invoice');
    const ret = h.ok(await h.api().post('/api/v1/purchase-returns').set(h.auth(ownerA)).send({
      returnDate: '2025-02-13',
      originalInvoiceId: invoiceIds!.zero,
      refundType: 'CREDIT',
      lines: [{ originalLineId: original.lines[0].id, qty: '1' }],
    }), 201, 'create purchase return') as { id: string; supplierTaxTreatment: string };
    expect(ret.supplierTaxTreatment).toBe('ZERO_RATED');
    const postedReturn = h.ok(await h.act(ownerA, `purchase-returns/${ret.id}/post`), 201, 'post purchase return') as {
      supplierTaxTreatment: string;
    };
    expect(postedReturn.supplierTaxTreatment).toBe('ZERO_RATED');

    const summary = h.ok(await h.get(ownerA, 'reports/tax-summary?from=2025-02-01&to=2025-02-28'), 200, 'tax summary') as {
      purchasesByTreatment: { treatment: string; purchasesBase: string; purchaseReturnsBase: string; netBase: string }[];
    };
    const zeroSummary = summary.purchasesByTreatment.find((row) => row.treatment === 'ZERO_RATED')!;
    const exemptSummary = summary.purchasesByTreatment.find((row) => row.treatment === 'EXEMPT')!;
    expect([m3(zeroSummary.purchasesBase), m3(zeroSummary.purchaseReturnsBase), m3(zeroSummary.netBase)]).toEqual([
      '20.000',
      '10.000',
      '10.000',
    ]);
    expect([m3(exemptSummary.purchasesBase), m3(exemptSummary.purchaseReturnsBase), m3(exemptSummary.netBase)]).toEqual([
      '40.000',
      '0.000',
      '40.000',
    ]);
    await verify(ownerA);

    expect((await h.api().get(`/api/v1/parties/${zeroSupplier}`).set(h.auth(ownerB))).status).toBe(404);
    expect((await h.api().get(`/api/v1/purchase-invoices/${invoiceIds!.zero}`).set(h.auth(ownerB))).status).toBe(404);
    const crossTenantInvoice = await h.api().post('/api/v1/purchase-invoices').set(h.auth(ownerB)).send({
      invoiceDate: '2025-02-14',
      supplierId: zeroSupplier,
      warehouseId: warehouseB,
      paymentType: 'CREDIT',
      lines: [{ itemId: itemB, qty: '1', unitCost: '10.000' }],
    });
    expect(crossTenantInvoice.status).toBeGreaterThanOrEqual(400);

    const tenantBInvoice = await postInvoice(ownerB, (await createInvoice(
      ownerB,
      tenantBSupplier,
      itemB,
      warehouseB,
      '2025-02-15',
      '1',
      tax16B,
    )).id);
    const bCategories = (await h.get(ownerB, 'tax-categories')).body as { id: string; code: string }[];
    const bExemptCategory = bCategories.find((category) => category.code === 'EXEMPT_PURCHASE')!;
    expect(tenantBInvoice.lines[0].taxCategoryId).toBe(bExemptCategory.id);
    expect(bExemptCategory.id).not.toBe(exemptCategoryA);
    await verify(ownerB);
  });
});
