/**
 * Supplier tax treatment stays zero-rated when a quote is received.
 */
import 'dotenv/config';
import { Decimal } from 'decimal.js';
import { bootApi, kit, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const RUN = Date.now().toString(36);

let boot: Booted;
let h: ReturnType<typeof kit>;

afterAll(async () => {
  if (boot) await stopApi(boot);
});

it('receives an exempt supplier quote with zero tax and a net offer total', async () => {
  boot = await bootApi(3627);
  h = kit(boot.base, `quote-tax-${RUN}`);

  const owner = h.ok(
    await h.api().post('/api/v1/auth/register').send({
      tenantName: `Quote tax ${RUN}`,
      ownerName: 'Quote Tax Owner',
      email: `quote-tax-${RUN}@test.dev`,
      password: PASS,
    }),
    201,
    'register quote tenant',
  ) as { accessToken: string };
  const token = owner.accessToken;

  h.ok(
    await h.api().post('/api/v1/fiscal-years').set(h.auth(token)).send({
      code: '2025',
      startDate: '2025-01-01',
      endDate: '2025-12-31',
    }),
    201,
    'create fiscal year',
  );
  h.ok(await h.api().patch('/api/v1/company').set(h.auth(token)).send({ procurementLevel: 'FULL' }), 200, 'enable FULL procurement');

  const pcs = ((await h.get(token, 'units')).body as { id: string; code: string }[]).find((unit) => unit.code === 'PCS')!.id;
  const tax16 = ((await h.get(token, 'tax-categories')).body as { id: string; rate: string }[]).find((tax) =>
    new Decimal(tax.rate).eq(16),
  )!.id;
  const item = h.ok(
    await h.api().post('/api/v1/items').set(h.auth(token)).send({
      code: 'QUOTE-ITEM',
      nameAr: 'QUOTE-ITEM',
      baseUnitId: pcs,
      taxCategoryId: tax16,
    }),
    201,
    'create item',
  ) as { id: string };
  const supplier = h.ok(
    await h.api().post('/api/v1/parties').set(h.auth(token)).send({
      code: 'QUOTE-EXEMPT',
      nameAr: 'QUOTE-EXEMPT',
      partyType: 'SUPPLIER',
      supplierTaxTreatment: 'EXEMPT',
    }),
    201,
    'create exempt supplier',
  ) as { id: string };
  const request = h.ok(
    await h.api().post('/api/v1/purchase-requests').set(h.auth(token)).send({
      requestDate: '2025-03-01',
      lines: [{ itemId: item.id, qty: '1' }],
    }),
    201,
    'create purchase request',
  ) as { id: string };
  h.ok(await h.act(token, `purchase-requests/${request.id}/submit`), 201, 'submit purchase request');
  h.ok(await h.act(token, `purchase-requests/${request.id}/approve`), 201, 'approve purchase request');

  const quote = h.ok(
    await h.api().post('/api/v1/purchase-quotes').set(h.auth(token)).send({
      requestId: request.id,
      supplierId: supplier.id,
      quoteDate: '2025-03-01',
    }),
    201,
    'create purchase quote',
  ) as { id: string; lines: { id: string }[] };
  h.ok(await h.act(token, `purchase-quotes/${quote.id}/send`), 201, 'send purchase quote');

  const received = h.ok(
    await h.act(token, `purchase-quotes/${quote.id}/receive`, {
      lines: [{ lineId: quote.lines[0]!.id, unitPrice: '10.000' }],
    }),
    201,
    'receive purchase quote',
  ) as {
    supplierTaxTreatment: string;
    netTotal: string;
    taxTotal: string;
    grandTotal: string;
    lines: { taxCategoryId: string; taxRate: string; taxAmount: string; lineTotal: string }[];
  };
  const categories = (await h.get(token, 'tax-categories')).body as { id: string; code: string }[];
  const exemptCategoryId = categories.find((category) => category.code === 'EXEMPT_PURCHASE')!.id;

  expect(received.supplierTaxTreatment).toBe('EXEMPT');
  expect([received.netTotal, received.taxTotal, received.grandTotal]).toEqual(['10', '0', '10']);
  expect(received.lines[0]).toMatchObject({
    taxCategoryId: exemptCategoryId,
    taxRate: '0',
    taxAmount: '0',
    lineTotal: '10',
  });
});
