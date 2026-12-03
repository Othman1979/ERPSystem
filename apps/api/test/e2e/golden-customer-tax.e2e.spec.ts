/**
 * Phase 33 customer-tax acceptance scenarios CT1–CT10.
 * Real MariaDB (E2E_DB_NAME) + built API.
 */
import 'dotenv/config';
import { Decimal } from 'decimal.js';
import { bootApi, kit, m3, PASS, stopApi, type Booted } from './support/sales-order-kit.js';
import { typeName } from '../../src/platform/einvoice/ubl-render.js';

const RUN = Date.now().toString(36);
const TREATMENT = 'EXEMPT_ENTITY';

let boot: Booted;
let h: ReturnType<typeof kit>;
let owner = '';
let tenantA = '';
let warehouse = '';
let item = '';
let standardCustomer = '';
let supplier = '';
let tax16 = '';
let zeroCategory = '';
let exemptCustomer = '';
let exemptInvoice: { id: string; journalEntryId: string; lines: { id: string; taxRate: string; taxCategoryId: string }[] } | undefined;
const accounts: Record<string, string> = {};

const createParty = async (token: string, code: string, treatment?: string, fields: object = {}) =>
  h.ok(
    await h.api().post('/api/v1/parties').set(h.auth(token)).send({
      code,
      nameAr: code,
      partyType: 'CUSTOMER',
      ...(treatment ? { taxTreatment: treatment } : {}),
      ...fields,
    }),
    201,
    `create party ${code}`,
  ) as { id: string };

const createDraft = async (body: object) =>
  h.ok(await h.api().post('/api/v1/sales-invoices').set(h.auth(owner)).send(body), 201, 'create sales invoice') as { id: string };

const postInvoice = async (body: object) => {
  const draft = await createDraft(body);
  return h.ok(await h.act(owner, `sales-invoices/${draft.id}/post`), 201, 'post sales invoice') as {
    id: string;
    journalEntryId: string;
    taxTreatment: string;
    netTotal: string;
    taxTotal: string;
    grandTotal: string;
    lines: { id: string; taxRate: string; taxCategoryId: string }[];
  };
};

const createConfirmedOrder = async (
  code: string,
  treatment: string,
  orderDate: string,
  qty = '1',
  unitPrice = '10.000',
) => {
  const customer = await createParty(owner, code, treatment);
  const order = h.ok(
    await h.api().post('/api/v1/sales-orders').set(h.auth(owner)).send({
      orderDate,
      customerId: customer.id,
      warehouseId: warehouse,
      lines: [{ itemId: item, qty, unitPrice }],
    }),
    201,
    'create sales order',
  ) as { id: string; taxTreatment: string };
  h.ok(await h.act(owner, `sales-orders/${order.id}/confirm`), 201, 'confirm sales order');
  return { customer, order };
};

async function journalLines(entryId: string): Promise<string[]> {
  const body = h.ok(await h.get(owner, `journal-entries/${entryId}`), 200, 'journal entry');
  return (body.lines as { account: { code: string }; debit: string; credit: string }[])
    .map((line) => `${line.account.code} ${new Decimal(line.debit).gt(0) ? `Dr ${m3(line.debit)}` : `Cr ${m3(line.credit)}`}`)
    .sort();
}

beforeAll(async () => {
  boot = await bootApi(3625);
  h = kit(boot.base, `ct-${RUN}`);
  const tenantName = `CustomerTax ${RUN}`;
  const registration = h.ok(
    await h.api().post('/api/v1/auth/register').send({
      tenantName,
      ownerName: 'Customer Tax Owner',
      email: `customer-tax-${RUN}@test.dev`,
      password: PASS,
    }),
    201,
    'register tenant A',
  ) as { accessToken: string };
  owner = registration.accessToken;
  const [tenant] = (await boot.db.query('SELECT id FROM tenants WHERE name = ?', [tenantName])) as { id: bigint }[];
  tenantA = String(tenant.id);
  expect((await h.api().post('/api/v1/fiscal-years').set(h.auth(owner)).send({
    code: '2025',
    startDate: '2025-01-01',
    endDate: '2025-12-31',
  })).status).toBe(201);
  warehouse = (await h.api().post('/api/v1/warehouses').set(h.auth(owner)).send({ code: 'W1', nameAr: 'W1' })).body.id as string;
  const units = (await h.get(owner, 'units')).body as { id: string; code: string }[];
  const pcs = units.find((unit) => unit.code === 'PCS')!.id;
  const taxCategories = (await h.get(owner, 'tax-categories')).body as { id: string; rate: string }[];
  tax16 = taxCategories.find((category) => new Decimal(category.rate).eq(16))!.id;
  standardCustomer = (await createParty(owner, 'CT-STD')).id;
  supplier = h.ok(
    await h.api().post('/api/v1/parties').set(h.auth(owner)).send({ code: 'CT-SUP', nameAr: 'CT-SUP', partyType: 'SUPPLIER' }),
    201,
    'create supplier',
  ).id as string;
  item = h.ok(
    await h.api().post('/api/v1/items').set(h.auth(owner)).send({
      code: 'CT-ITEM',
      nameAr: 'CT-ITEM',
      baseUnitId: pcs,
      taxCategoryId: tax16,
      salePrice: '100.000',
    }),
    201,
    'create item',
  ).id as string;
  const purchase = h.ok(
    await h.api().post('/api/v1/purchase-invoices').set(h.auth(owner)).send({
      invoiceDate: '2025-02-01',
      supplierId: supplier,
      warehouseId: warehouse,
      paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '20', unitCost: '6.000' }],
    }),
    201,
    'create opening stock purchase',
  ) as { id: string };
  h.ok(await h.act(owner, `purchase-invoices/${purchase.id}/post`), 201, 'post stock purchase');
  const mappings = (await boot.db.query(
    'SELECT m.mapping_key AS k, a.code FROM account_mappings m JOIN accounts a ON a.id = m.account_id WHERE m.tenant_id = ?',
    [tenant.id],
  )) as { k: string; code: string }[];
  for (const mapping of mappings) accounts[mapping.k] = mapping.code;
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
});

describe('Phase 33 customer tax treatment — CT1–CT10', () => {
  it('CT1 STANDARD keeps 16% tax and the existing balanced journal', async () => {
    const invoice = await postInvoice({
      invoiceDate: '2025-02-02',
      customerId: standardCustomer,
      warehouseId: warehouse,
      paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '2', unitPrice: '100.000' }],
    });
    expect([m3(invoice.netTotal), m3(invoice.taxTotal), m3(invoice.grandTotal)]).toEqual(['200.000', '32.000', '232.000']);
    expect(await journalLines(invoice.journalEntryId)).toContain(`${accounts.OUTPUT_TAX} Cr 32.000`);
  });

  it('CT2 EXEMPT_ENTITY forces ZERO_RATED_O, protects its settings, and is tenant isolated', async () => {
    const party = await createParty(owner, 'CT-EXEMPT', TREATMENT, { taxExemptionRef: 'EX-1' });
    exemptCustomer = party.id;
    const draft = await createDraft({
      invoiceDate: '2025-02-03',
      customerId: exemptCustomer,
      warehouseId: warehouse,
      paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '2', unitPrice: '100.000', taxCategoryId: tax16 }],
    });
    const categories = (await h.get(owner, 'tax-categories')).body as {
      id: string; code: string; rate: string; einvoiceCode: string | null; isDefault: boolean;
    }[];
    const zero = categories.find((category) => category.code === 'ZERO_RATED_O')!;
    zeroCategory = zero.id;
    expect(new Decimal(zero.rate).eq(0)).toBe(true);
    expect(zero).toMatchObject({ einvoiceCode: 'O', isDefault: false });
    for (const change of [{ rate: '1' }, { einvoiceCode: 'S' }, { isActive: false }, { isDefault: true }]) {
      expect(h.err(await h.api().patch(`/api/v1/tax-categories/${zero.id}`).set(h.auth(owner)).send(change))[1]).toBe('VALIDATION');
    }
    expect((await h.api().patch(`/api/v1/tax-categories/${zero.id}`).set(h.auth(owner)).send({ nameEn: 'Allowed name edit' })).status).toBe(200);
    const posted = h.ok(await h.act(owner, `sales-invoices/${draft.id}/post`), 201, 'post exempt invoice') as typeof exemptInvoice;
    exemptInvoice = posted!;
    expect(exemptInvoice.lines[0].taxCategoryId).toBe(zeroCategory);
    expect(new Decimal(exemptInvoice.lines[0].taxRate).eq(0)).toBe(true);
    expect((await journalLines(exemptInvoice.journalEntryId)).some((line) => line.startsWith(`${accounts.OUTPUT_TAX} `))).toBe(false);

    const tenantName = `CustomerTax B ${RUN}`;
    const tenantB = h.ok(
      await h.api().post('/api/v1/auth/register').send({
        tenantName, ownerName: 'Owner B', email: `customer-tax-b-${RUN}@test.dev`, password: PASS,
      }),
      201,
      'register tenant B',
    ) as { accessToken: string };
    expect((await h.get(tenantB.accessToken, `parties/${exemptCustomer}`)).status).toBe(404);
    const [{ id: tenantBId }] = (await boot.db.query('SELECT id FROM tenants WHERE name = ?', [tenantName])) as { id: bigint }[];
    await h.ok(
      await h.api().post('/api/v1/fiscal-years').set(h.auth(tenantB.accessToken)).send({
        code: '2025', startDate: '2025-01-01', endDate: '2025-12-31',
      }),
      201,
      'create tenant B fiscal year',
    );
    const warehouseB = (await h.api().post('/api/v1/warehouses').set(h.auth(tenantB.accessToken)).send({ code: 'WB', nameAr: 'WB' })).body.id as string;
    const pcsB = ((await h.get(tenantB.accessToken, 'units')).body as { id: string; code: string }[]).find((unit) => unit.code === 'PCS')!.id;
    const tax16B = ((await h.get(tenantB.accessToken, 'tax-categories')).body as { id: string; rate: string }[])
      .find((category) => new Decimal(category.rate).eq(16))!.id;
    const customerB = await createParty(tenantB.accessToken, 'CT-B-EXPORT', 'EXPORT');
    const itemB = (await h.api().post('/api/v1/items').set(h.auth(tenantB.accessToken)).send({
      code: 'CT-B-ITEM', nameAr: 'CT-B-ITEM', baseUnitId: pcsB, taxCategoryId: tax16B,
    })).body.id as string;
    const createBody = {
      invoiceDate: '2025-02-03', customerId: customerB.id, warehouseId: warehouseB, paymentType: 'CREDIT',
      lines: [{ itemId: itemB, qty: '1', unitPrice: '10.000' }],
    };
    const drafts = await Promise.all([
      h.api().post('/api/v1/sales-invoices').set(h.auth(tenantB.accessToken)).send(createBody),
      h.api().post('/api/v1/sales-invoices').set(h.auth(tenantB.accessToken)).send(createBody),
    ]);
    expect(drafts.map((res) => res.status)).toEqual([201, 201]);
    const [rowsA, rowsB] = await Promise.all([
      boot.db.query('SELECT id FROM tax_categories WHERE tenant_id = ? AND code = ?', [tenantA, 'ZERO_RATED_O']),
      boot.db.query('SELECT id FROM tax_categories WHERE tenant_id = ? AND code = ?', [tenantBId, 'ZERO_RATED_O']),
    ]) as [{ id: bigint }[], { id: bigint }[]];
    expect(rowsA).toHaveLength(1);
    expect(rowsB).toHaveLength(1);
    expect(rowsA[0].id).not.toBe(rowsB[0].id);
  });

  it('CT3 inclusive unit price 100 stays at 100 for an exempt customer', async () => {
    await h.patchCompany(owner, { pricesIncludeTax: true });
    const invoice = await postInvoice({
      invoiceDate: '2025-02-04', customerId: exemptCustomer, warehouseId: warehouse, paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '2', unitPrice: '100.000' }],
    });
    expect([m3(invoice.netTotal), m3(invoice.taxTotal), m3(invoice.grandTotal)]).toEqual(['200.000', '0.000', '200.000']);
  });

  it('CT3 inclusive unit price 116 stays at 116 with zero tax', async () => {
    const invoice = await postInvoice({
      invoiceDate: '2025-02-05', customerId: exemptCustomer, warehouseId: warehouse, paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '2', unitPrice: '116.000' }],
    });
    expect([m3(invoice.netTotal), m3(invoice.taxTotal), m3(invoice.grandTotal)]).toEqual(['232.000', '0.000', '232.000']);
    await h.patchCompany(owner, { pricesIncludeTax: false });
  });

  it('CT4 requires development-zone documents and rejects expiry before invoice date', async () => {
    const missing = await h.api().post('/api/v1/parties').set(h.auth(owner)).send({
      code: 'CT-ZONE-BAD', nameAr: 'Zone', partyType: 'CUSTOMER', taxTreatment: 'DEVELOPMENT_ZONE',
    });
    expect(h.err(missing)).toEqual([400, 'CUSTOMER_TAX_EXEMPTION_INVALID']);
    const party = await createParty(owner, 'CT-ZONE', 'DEVELOPMENT_ZONE', {
      taxNumber: '123456', taxExemptionRef: 'ZONE-EX', taxExemptionExpiresAt: '2025-02-10',
    });
    const draft = await createDraft({
      invoiceDate: '2025-02-09', customerId: party.id, warehouseId: warehouse, paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '1', unitPrice: '10.000' }],
    });
    await h.ok(await h.api().put(`/api/v1/parties/${party.id}`).set(h.auth(owner)).send({
      taxTreatment: 'DEVELOPMENT_ZONE', taxNumber: '123456', taxExemptionRef: 'ZONE-EX',
      taxExemptionExpiresAt: '2025-02-08',
    }), 200, 'expire development-zone letter');
    expect(h.err(await h.act(owner, `sales-invoices/${draft.id}/post`))).toEqual([400, 'CUSTOMER_TAX_EXEMPTION_INVALID']);
    const supplierTreatment = await h.api().post('/api/v1/parties').set(h.auth(owner)).send({
      code: 'CT-SUP-EXPORT', nameAr: 'Supplier', partyType: 'SUPPLIER', taxTreatment: 'EXPORT',
    });
    expect(h.err(supplierTreatment)[1]).toBe('VALIDATION');
  });

  it('CT5 returns one exempt unit at zero tax with the original treatment', async () => {
    const original = h.ok(await h.get(owner, `sales-invoices/${exemptInvoice!.id}`), 200, 'read exempt invoice') as {
      lines: { id: string }[];
    };
    const draft = h.ok(await h.api().post('/api/v1/sales-returns').set(h.auth(owner)).send({
      returnDate: '2025-02-06', originalInvoiceId: exemptInvoice!.id, refundType: 'CREDIT',
      lines: [{ originalLineId: original.lines[0].id, qty: '1' }],
    }), 201, 'create exempt return') as { id: string };
    const ret = h.ok(await h.act(owner, `sales-returns/${draft.id}/post`), 201, 'post exempt return') as {
      taxTreatment: string; netTotal: string; taxTotal: string; grandTotal: string; journalEntryId: string;
    };
    expect([m3(ret.netTotal), m3(ret.taxTotal), m3(ret.grandTotal), ret.taxTreatment]).toEqual([
      '100.000', '0.000', '100.000', 'EXEMPT_ENTITY',
    ]);
    expect(await journalLines(ret.journalEntryId)).toContain(`${accounts.SALES_RETURNS} Dr 100.000`);
  });

  it('CT6 maps the JoFotara names and keeps income local', () => {
    expect(typeName({ track: 'GENERAL_SALES', trade: 'LOCAL', paymentTerms: 'cash' })).toBe('012');
    expect(typeName({ track: 'GENERAL_SALES', trade: 'LOCAL', paymentTerms: 'receivable' })).toBe('022');
    expect(typeName({ track: 'GENERAL_SALES', trade: 'EXPORT', paymentTerms: 'cash' })).toBe('112');
    expect(typeName({ track: 'GENERAL_SALES', trade: 'EXPORT', paymentTerms: 'receivable' })).toBe('122');
    expect(typeName({ track: 'GENERAL_SALES', trade: 'DEVELOPMENT_ZONE', paymentTerms: 'cash' })).toBe('212');
    expect(typeName({ track: 'GENERAL_SALES', trade: 'DEVELOPMENT_ZONE', paymentTerms: 'receivable' })).toBe('222');
    expect(typeName({ track: 'INCOME', trade: 'DEVELOPMENT_ZONE', paymentTerms: 'cash' })).toBe('011');
  });

  it('CT7 rejects a changed treatment until the draft is re-saved under a document lock', async () => {
    const party = await createParty(owner, 'CT-CHANGED');
    const body = {
      invoiceDate: '2025-02-07', customerId: party.id, warehouseId: warehouse, paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '1', unitPrice: '10.000', taxCategoryId: tax16 }],
    };
    const draft = await createDraft(body);
    await h.ok(await h.api().put(`/api/v1/parties/${party.id}`).set(h.auth(owner)).send({ taxTreatment: 'EXPORT' }), 200, 'change customer treatment');
    expect(h.err(await h.act(owner, `sales-invoices/${draft.id}/post`))).toEqual([409, 'CUSTOMER_TAX_TREATMENT_CHANGED']);
    const resaved = h.ok(await h.updateLocked(owner, 'SALES_INVOICE', draft.id, body), 200, 're-save draft') as {
      taxTreatment: string; lines: { taxRate: string; taxCategoryId: string }[];
    };
    expect(resaved.taxTreatment).toBe('EXPORT');
    expect(resaved.lines[0].taxCategoryId).toBe(zeroCategory);
    expect(new Decimal(resaved.lines[0].taxRate).eq(0)).toBe(true);
    h.ok(await h.act(owner, `sales-invoices/${draft.id}/post`), 201, 'post re-saved draft');
  });

  it('CT8 forces ZERO_RATED_O even when EXPORT DTO supplies the standard category', async () => {
    const party = await createParty(owner, 'CT-EXPORT', 'EXPORT');
    const invoice = await postInvoice({
      invoiceDate: '2025-02-08', customerId: party.id, warehouseId: warehouse, paymentType: 'CREDIT',
      lines: [{ itemId: item, qty: '1', unitPrice: '10.000', taxCategoryId: tax16 }],
    });
    expect(invoice.lines[0].taxCategoryId).toBe(zeroCategory);
    expect(new Decimal(invoice.lines[0].taxRate).eq(0)).toBe(true);
  });

  const registerTreatmentChangeTests = () => {
    it('re-resolves the remaining EXPORT order quantity at the standard tax rate after treatment changes', async () => {
      const { customer, order } = await createConfirmedOrder(
        'CT-ORDER-EXPORT-TO-STANDARD',
        'EXPORT',
        '2025-02-10',
        '2',
        '100.000',
      );
      expect(order.taxTreatment).toBe('EXPORT');
      const firstDraft = h.ok(
        await h.act(owner, `sales-orders/${order.id}/invoice`, { invoiceDate: '2025-02-10' }),
        201,
        'create first export invoice',
      ) as { id: string };
      const firstDraftDetails = (await h.get(owner, `sales-invoices/${firstDraft.id}`)).body as {
        lines: { itemId: string; orderLineId: string; unitPrice: string }[];
      };
      const firstLine = firstDraftDetails.lines[0]!;
      h.ok(
        await h.updateLocked(owner, 'SALES_INVOICE', firstDraft.id, {
          invoiceDate: '2025-02-10',
          customerId: customer.id,
          warehouseId: warehouse,
          paymentType: 'CREDIT',
          lines: [{ itemId: firstLine.itemId, qty: '1', unitPrice: firstLine.unitPrice, orderLineId: firstLine.orderLineId }],
        }),
        200,
        'set first invoice quantity',
      );
      const firstPosted = h.ok(
        await h.act(owner, `sales-invoices/${firstDraft.id}/post`),
        201,
        'post first export invoice',
      ) as { taxTreatment: string; netTotal: string; taxTotal: string; grandTotal: string };
      expect(firstPosted.taxTreatment).toBe('EXPORT');
      expect([m3(firstPosted.netTotal), m3(firstPosted.taxTotal), m3(firstPosted.grandTotal)]).toEqual([
        '100.000',
        '0.000',
        '100.000',
      ]);
      const partiallyInvoiced = (await h.get(owner, `sales-orders/${order.id}`)).body;
      expect(partiallyInvoiced.status).toBe('PARTIALLY_INVOICED');
      expect(new Decimal(partiallyInvoiced.lines[0].invoicedQty).eq(1)).toBe(true);

      h.ok(
        await h.api().put(`/api/v1/parties/${customer.id}`).set(h.auth(owner)).send({ taxTreatment: 'STANDARD' }),
        200,
        'change customer to STANDARD',
      );
      const remainingDraft = h.ok(
        await h.act(owner, `sales-orders/${order.id}/invoice`, { invoiceDate: '2025-02-10', paymentType: 'CREDIT' }),
        201,
        'create standard invoice for remaining quantity',
      ) as {
        id: string;
        taxTreatment: string;
        netTotal: string;
        taxTotal: string;
        grandTotal: string;
        lines: { taxCategoryId: string; taxRate: string }[];
      };
      expect(remainingDraft.taxTreatment).toBe('STANDARD');
      expect([m3(remainingDraft.netTotal), m3(remainingDraft.taxTotal), m3(remainingDraft.grandTotal)]).toEqual([
        '100.000',
        '16.000',
        '116.000',
      ]);
      expect(remainingDraft.lines[0]!.taxCategoryId).toBe(tax16);
      expect(new Decimal(remainingDraft.lines[0]!.taxRate).eq(16)).toBe(true);
      const remainingPosted = h.ok(
        await h.act(owner, `sales-invoices/${remainingDraft.id}/post`),
        201,
        'post standard invoice for remaining quantity',
      ) as { taxTreatment: string; grandTotal: string };
      expect(remainingPosted.taxTreatment).toBe('STANDARD');
      expect(m3(remainingPosted.grandTotal)).toBe('116.000');
    });

    it('re-resolves a STANDARD order using zero-rated O after the customer becomes EXPORT', async () => {
      const { customer, order } = await createConfirmedOrder('CT-ORDER-STANDARD-TO-EXPORT', 'STANDARD', '2025-02-11');
      expect(order.taxTreatment).toBe('STANDARD');
      h.ok(
        await h.api().put(`/api/v1/parties/${customer.id}`).set(h.auth(owner)).send({ taxTreatment: 'EXPORT' }),
        200,
        'change customer to EXPORT',
      );
      const draft = h.ok(
        await h.act(owner, `sales-orders/${order.id}/invoice`, { invoiceDate: '2025-02-11', paymentType: 'CREDIT' }),
        201,
        'create export invoice from standard order',
      ) as {
        id: string;
        taxTreatment: string;
        taxTotal: string;
        lines: { taxCategoryId: string; taxRate: string }[];
      };
      expect(draft.taxTreatment).toBe('EXPORT');
      expect(new Decimal(draft.taxTotal).eq(0)).toBe(true);
      expect(draft.lines[0]!.taxCategoryId).toBe(zeroCategory);
      expect(new Decimal(draft.lines[0]!.taxRate).eq(0)).toBe(true);
      h.ok(await h.act(owner, `sales-invoices/${draft.id}/post`), 201, 'post export invoice');
    });

    it('converts an accepted EXPORT quote using the current STANDARD treatment', async () => {
      const customer = await createParty(owner, 'CT-QUOTE-EXPORT-TO-STANDARD', 'EXPORT');
      const quote = h.ok(
        await h.api().post('/api/v1/sales-quotes').set(h.auth(owner)).send({
          quoteDate: '2025-02-12',
          validUntil: '2027-12-31',
          customerId: customer.id,
          warehouseId: warehouse,
          lines: [{ itemId: item, qty: '1', unitPrice: '10.000' }],
        }),
        201,
        'create export quote',
      ) as { id: string; taxTreatment: string };
      expect(quote.taxTreatment).toBe('EXPORT');
      h.ok(await h.act(owner, `sales-quotes/${quote.id}/send`), 201, 'send export quote');
      h.ok(await h.act(owner, `sales-quotes/${quote.id}/accept`), 201, 'accept export quote');
      h.ok(
        await h.api().put(`/api/v1/parties/${customer.id}`).set(h.auth(owner)).send({ taxTreatment: 'STANDARD' }),
        200,
        'change customer to STANDARD',
      );
      const order = h.ok(
        await h.act(owner, `sales-quotes/${quote.id}/convert`, { warehouseId: warehouse, orderDate: '2025-02-12' }),
        201,
        'convert quote using STANDARD treatment',
      ) as {
        taxTreatment: string;
        netTotal: string;
        taxTotal: string;
        grandTotal: string;
        lines: { taxCategoryId: string; taxRate: string }[];
      };
      expect(order.taxTreatment).toBe('STANDARD');
      expect([m3(order.netTotal), m3(order.taxTotal), m3(order.grandTotal)]).toEqual(['10.000', '1.600', '11.600']);
      expect(order.lines[0]!.taxCategoryId).toBe(tax16);
      expect(new Decimal(order.lines[0]!.taxRate).eq(16)).toBe(true);
    });

    it('keeps a STANDARD quote line tax when the item category changes before conversion', async () => {
      const customer = await createParty(owner, 'CT-QUOTE-STANDARD-SOURCE-TAX');
      const quote = h.ok(
        await h.api().post('/api/v1/sales-quotes').set(h.auth(owner)).send({
          quoteDate: '2025-02-13',
          validUntil: '2027-12-31',
          customerId: customer.id,
          warehouseId: warehouse,
          lines: [{ itemId: item, qty: '1', unitPrice: '10.000' }],
        }),
        201,
        'create standard quote',
      ) as { id: string; lines: { taxCategoryId: string; taxRate: string }[] };
      expect(quote.lines[0]!.taxCategoryId).toBe(tax16);
      expect(new Decimal(quote.lines[0]!.taxRate).eq(16)).toBe(true);
      h.ok(await h.act(owner, `sales-quotes/${quote.id}/send`), 201, 'send standard quote');
      h.ok(await h.act(owner, `sales-quotes/${quote.id}/accept`), 201, 'accept standard quote');

      await boot.db.query('UPDATE items SET tax_category_id = ? WHERE tenant_id = ? AND id = ?', [
        zeroCategory,
        tenantA,
        item,
      ]);
      try {
        const order = h.ok(
          await h.act(owner, `sales-quotes/${quote.id}/convert`, { warehouseId: warehouse, orderDate: '2025-02-13' }),
          201,
          'convert standard quote',
        ) as {
          taxTreatment: string;
          netTotal: string;
          taxTotal: string;
          grandTotal: string;
          lines: { taxCategoryId: string; taxRate: string }[];
        };
        expect(order.taxTreatment).toBe('STANDARD');
        expect([m3(order.netTotal), m3(order.taxTotal), m3(order.grandTotal)]).toEqual(['10.000', '1.600', '11.600']);
        expect(order.lines[0]!.taxCategoryId).toBe(tax16);
        expect(new Decimal(order.lines[0]!.taxRate).eq(16)).toBe(true);
      } finally {
        await boot.db.query('UPDATE items SET tax_category_id = ? WHERE tenant_id = ? AND id = ?', [
          tax16,
          tenantA,
          item,
        ]);
      }
    });
  };

  it('CT9–CT10 keeps EXPORT zero-rated through quote/order/invoice and preserves deductible input tax', async () => {
    const party = await createParty(owner, 'CT-CYCLE-EXPORT', 'EXPORT');
    const quote = h.ok(await h.api().post('/api/v1/sales-quotes').set(h.auth(owner)).send({
      quoteDate: '2025-02-09', validUntil: '2027-12-31', customerId: party.id, warehouseId: warehouse,
      lines: [{ itemId: item, qty: '1', unitPrice: '10.000' }],
    }), 201, 'create export quote') as { id: string; taxTreatment: string; lines: { taxRate: string }[] };
    expect(quote.taxTreatment).toBe('EXPORT');
    expect(new Decimal(quote.lines[0].taxRate).eq(0)).toBe(true);
    h.ok(await h.act(owner, `sales-quotes/${quote.id}/send`), 201, 'send quote');
    h.ok(await h.act(owner, `sales-quotes/${quote.id}/accept`), 201, 'accept quote');
    const order = h.ok(await h.act(owner, `sales-quotes/${quote.id}/convert`, {
      warehouseId: warehouse,
      orderDate: '2025-02-09',
    }), 201, 'convert quote') as {
      id: string; taxTreatment: string; lines: { taxRate: string }[];
    };
    expect(order.taxTreatment).toBe('EXPORT');
    expect(new Decimal(order.lines[0].taxRate).eq(0)).toBe(true);
    h.ok(await h.act(owner, `sales-orders/${order.id}/confirm`), 201, 'confirm order');
    const invoiceDraft = h.ok(await h.act(owner, `sales-orders/${order.id}/invoice`, {
      invoiceDate: '2025-02-09', paymentType: 'CREDIT',
    }), 201, 'create invoice from order') as { id: string; taxTreatment: string; lines: { taxRate: string }[] };
    expect(invoiceDraft.taxTreatment).toBe('EXPORT');
    expect(new Decimal(invoiceDraft.lines[0].taxRate).eq(0)).toBe(true);
    h.ok(await h.act(owner, `sales-invoices/${invoiceDraft.id}/post`), 201, 'post order invoice');
    const summary = h.ok(await h.get(owner, 'reports/tax-summary?from=2025-02-01&to=2025-02-28'), 200, 'tax summary') as {
      zeroRatedByTreatment: { treatment: string; salesBase: string; salesReturnsBase: string; outputBase: string }[];
      totals: { inputTax: string; outputTax: string; payable: string };
    };
    expect(summary.zeroRatedByTreatment.find((row) => row.treatment === 'EXPORT')!.outputBase).toBe('30.000');
    expect(summary.zeroRatedByTreatment.find((row) => row.treatment === 'EXEMPT_ENTITY')!.outputBase).toBe('532.000');
    expect(summary.totals.inputTax).toBe('19.200');
    expect(new Decimal(summary.totals.payable).eq(new Decimal(summary.totals.outputTax).minus('19.200'))).toBe(true);
    const trialBalance = h.ok(await h.get(owner, 'reports/trial-balance'), 200, 'trial balance') as { balanced: boolean };
    expect(trialBalance.balanced).toBe(true);
    expect(h.ok(await h.get(owner, 'stock/verify'), 200, 'stock verification')).toMatchObject({ mismatches: [] });
  });

  registerTreatmentChangeTests();
});
