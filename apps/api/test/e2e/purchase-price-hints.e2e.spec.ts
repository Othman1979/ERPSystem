import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import mariadb, { type Connection } from 'mariadb';
import request from 'supertest';
import { addMember } from './support/members.js';
import { testDatabaseUrl, TEST_DB_NAME } from './support/test-db.js';

const API_PORT = 3726;
const BASE = `http://127.0.0.1:${API_PORT}`;
const RUN = Date.now().toString(36);
const PASS = 'test-password-123';

let server: ChildProcess;
let db: Connection;

const api = () => request(BASE);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

interface TenantOwner {
  token: string;
  tenantId: bigint;
  companyId: bigint;
}

interface InvoiceFixture {
  code: string;
  itemId?: string;
  date: string;
  supplierId: string;
  branchId: string;
  itemUnitId: string | null;
  qty: string;
  qtyBase: string;
  unitCost: string;
  netAmount: string;
  taxAmount: string;
  lineTotal: string;
  status?: 'DRAFT' | 'POSTED';
  consignmentSettlement?: boolean;
}

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await api().get('/api/v1/health')).status === 200) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error('API did not become healthy in time');
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

beforeAll(async () => {
  const databaseUrl = testDatabaseUrl();
  server = spawn('node', ['dist/main.js'], {
    cwd: path.resolve(import.meta.dirname, '..', '..'),
    env: { ...process.env, DATABASE_URL: databaseUrl, API_PORT: String(API_PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (data) => process.stderr.write(`[api] ${data}`));
  const url = new URL(databaseUrl);
  db = await mariadb.createConnection({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: TEST_DB_NAME,
  });
  await waitForHealth();
}, 60_000);

afterAll(async () => {
  server?.kill('SIGTERM');
  await once(server, 'exit').catch(() => undefined);
  await db?.end();
});

describe('Purchase price hints', () => {
  it('returns net price history, unit costs, tenant isolation and branch-scoped history', async () => {
    const registerTenant = async (suffix: string): Promise<TenantOwner> => {
      const name = `Price hints ${suffix} ${RUN}`;
      const registration = await api()
        .post('/api/v1/auth/register')
        .send({
          tenantName: name,
          ownerName: `Owner ${suffix}`,
          email: `price-hints-${suffix}-${RUN}@test.dev`,
          password: PASS,
        });
      expect(registration.status).toBe(201);
      const [tenant] = (await db.query('SELECT id FROM tenants WHERE name = ?', [name])) as { id: bigint }[];
      const [company] = (await db.query('SELECT id FROM companies WHERE tenant_id = ? ORDER BY id LIMIT 1', [
        tenant!.id,
      ])) as { id: bigint }[];
      return { token: registration.body.accessToken, tenantId: tenant!.id, companyId: company!.id };
    };

    const tenantA = await registerTenant('A');
    const tenantB = await registerTenant('B');
    const baseUnitResponse = await api().get('/api/v1/units').set(auth(tenantA.token));
    expect(baseUnitResponse.status).toBe(200);
    const baseUnitId = (baseUnitResponse.body as { id: string; code: string }[]).find((unit) => unit.code === 'PCS')?.id;
    expect(baseUnitId).toBeDefined();

    const packUnitResponse = await api()
      .post('/api/v1/units')
      .set(auth(tenantA.token))
      .send({ code: `PACK-${RUN}`, nameAr: 'حزمة', nameEn: 'Pack' });
    expect(packUnitResponse.status).toBe(201);

    const supplierOne = await api()
      .post('/api/v1/parties')
      .set(auth(tenantA.token))
      .send({ code: `PH-S1-${RUN}`, nameAr: 'المورد الأول', nameEn: 'Supplier One', partyType: 'SUPPLIER' });
    const supplierTwo = await api()
      .post('/api/v1/parties')
      .set(auth(tenantA.token))
      .send({ code: `PH-S2-${RUN}`, nameAr: 'المورد الثاني', nameEn: 'Supplier Two', partyType: 'BOTH' });
    expect([supplierOne.status, supplierTwo.status]).toEqual([201, 201]);

    const branches = (await db.query(
      'SELECT id, code FROM branches WHERE tenant_id = ? AND company_id = ? ORDER BY id',
      [tenantA.tenantId, tenantA.companyId],
    )) as { id: bigint; code: string }[];
    const mainBranch = branches.find((branch) => branch.code === 'MAIN') ?? branches[0];
    expect(mainBranch).toBeDefined();
    const now = new Date();
    await db.query(
      `INSERT INTO branches (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [tenantA.tenantId, tenantA.companyId, `PH-B2-${RUN}`, 'فرع ثان', now, now],
    );
    const [otherBranch] = (await db.query(
      'SELECT id FROM branches WHERE tenant_id = ? AND company_id = ? AND code = ?',
      [tenantA.tenantId, tenantA.companyId, `PH-B2-${RUN}`],
    )) as { id: bigint }[];
    const otherBranchId = otherBranch!.id.toString();

    const warehouseResponse = await api()
      .post('/api/v1/warehouses')
      .set(auth(tenantA.token))
      .set('X-Branch-Id', mainBranch!.id.toString())
      .send({ code: `PH-W-${RUN}`, nameAr: 'مستودع الأسعار' });
    expect(warehouseResponse.status).toBe(201);

    const itemResponse = await api()
      .post('/api/v1/items')
      .set(auth(tenantA.token))
      .send({ code: `PH-I-${RUN}`, nameAr: 'صنف الأسعار', baseUnitId });
    expect(itemResponse.status).toBe(201);
    const itemId = itemResponse.body.id as string;
    const itemUnitsResponse = await api()
      .put(`/api/v1/items/${itemId}/units`)
      .set(auth(tenantA.token))
      .send({
        units: [
          { unitId: baseUnitId, factorToBase: '2' },
          { unitId: packUnitResponse.body.id, factorToBase: '6', isDefaultPurchase: true },
        ],
      });
    expect(itemUnitsResponse.status).toBe(200);
    const itemUnits = (await db.query(
      'SELECT id, unit_id AS unitId FROM item_units WHERE tenant_id = ? AND item_id = ?',
      [tenantA.tenantId, itemId],
    )) as { id: bigint; unitId: bigint }[];
    const baseItemUnitId = itemUnits.find((unit) => unit.unitId.toString() === baseUnitId)?.id.toString();
    const packItemUnitId = itemUnits.find((unit) => unit.unitId.toString() === packUnitResponse.body.id)?.id.toString();
    expect(baseItemUnitId).toBeDefined();
    expect(packItemUnitId).toBeDefined();

    const baseOnlyItemResponse = await api()
      .post('/api/v1/items')
      .set(auth(tenantA.token))
      .send({ code: `PH-BASE-${RUN}`, nameAr: 'صنف بوحدة أساسية فقط', baseUnitId });
    expect(baseOnlyItemResponse.status).toBe(201);
    const baseOnlyItemId = baseOnlyItemResponse.body.id as string;
    const baseOnlyItemUnits = (await db.query(
      'SELECT id FROM item_units WHERE tenant_id = ? AND item_id = ?',
      [tenantA.tenantId, baseOnlyItemId],
    )) as { id: bigint }[];
    expect(baseOnlyItemUnits).toHaveLength(0);

    await db.query('UPDATE companies SET prices_include_tax = 1 WHERE tenant_id = ? AND id = ?', [
      tenantA.tenantId,
      tenantA.companyId,
    ]);
    const [pricesIncludeTax] = (await db.query(
      'SELECT prices_include_tax AS pricesIncludeTax FROM companies WHERE tenant_id = ? AND id = ?',
      [tenantA.tenantId, tenantA.companyId],
    )) as { pricesIncludeTax: number }[];
    expect(pricesIncludeTax?.pricesIncludeTax).toBe(1);

    const insertInvoice = async (fixture: InvoiceFixture) => {
      const status = fixture.status ?? 'POSTED';
      const invoiceNo = status === 'POSTED' ? `PH-${RUN}-${fixture.code}` : null;
      const result = (await db.query(
        `INSERT INTO purchase_invoices
           (tenant_id, company_id, branch_id, invoice_no, invoice_date, supplier_id, warehouse_id, payment_type,
            prices_include_tax, consignment_settlement, status, net_total, tax_total, grand_total, paid_amount,
            posted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'CREDIT', 1, ?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
        [
          tenantA.tenantId,
          tenantA.companyId,
          fixture.branchId,
          invoiceNo,
          fixture.date,
          fixture.supplierId,
          warehouseResponse.body.id,
          fixture.consignmentSettlement ? 1 : 0,
          status,
          fixture.netAmount,
          fixture.taxAmount,
          fixture.lineTotal,
          status === 'POSTED' ? new Date() : null,
        ],
      )) as { insertId: bigint };
      await db.query(
        `INSERT INTO purchase_invoice_lines
           (tenant_id, invoice_id, line_no, item_id, item_unit_id, qty, qty_base, unit_cost, discount_pct,
            discount_amount, net_amount, tax_rate, tax_amount, line_total, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, 0, 0, ?, 16, ?, ?, CURRENT_TIMESTAMP(3))`,
        [
          tenantA.tenantId,
          result.insertId,
          fixture.itemId ?? itemId,
          fixture.itemUnitId,
          fixture.qty,
          fixture.qtyBase,
          fixture.unitCost,
          fixture.netAmount,
          fixture.taxAmount,
          fixture.lineTotal,
        ],
      );
      return invoiceNo;
    };

    await insertInvoice({
      code: 'S1-OLD',
      date: '2026-01-01',
      supplierId: supplierOne.body.id,
      branchId: mainBranch!.id.toString(),
      itemUnitId: packItemUnitId!,
      qty: '1',
      qtyBase: '6',
      unitCost: '23.200000',
      netAmount: '20.000',
      taxAmount: '3.200',
      lineTotal: '23.200',
    });
    await insertInvoice({
      code: 'S1-NEW',
      date: '2026-01-15',
      supplierId: supplierOne.body.id,
      branchId: mainBranch!.id.toString(),
      itemUnitId: packItemUnitId!,
      qty: '1',
      qtyBase: '6',
      unitCost: '27.840000',
      netAmount: '24.000',
      taxAmount: '3.840',
      lineTotal: '27.840',
    });
    const latestInvoiceNo = await insertInvoice({
      code: 'S2-CONSIGNMENT',
      date: '2026-02-01',
      supplierId: supplierTwo.body.id,
      branchId: otherBranchId,
      itemUnitId: baseItemUnitId!,
      qty: '2',
      qtyBase: '2',
      unitCost: '11.600000',
      netAmount: '20.000',
      taxAmount: '3.200',
      lineTotal: '23.200',
      consignmentSettlement: true,
    });
    await insertInvoice({
      code: 'BASE-ONLY',
      itemId: baseOnlyItemId,
      date: '2026-01-05',
      supplierId: supplierOne.body.id,
      branchId: mainBranch!.id.toString(),
      itemUnitId: null,
      qty: '2',
      qtyBase: '2',
      unitCost: '5.800000',
      netAmount: '10.000',
      taxAmount: '1.600',
      lineTotal: '11.600',
    });
    await insertInvoice({
      code: 'DRAFT',
      date: '2026-03-01',
      supplierId: supplierOne.body.id,
      branchId: mainBranch!.id.toString(),
      itemUnitId: packItemUnitId!,
      qty: '1',
      qtyBase: '6',
      unitCost: '580.000000',
      netAmount: '500.000',
      taxAmount: '80.000',
      lineTotal: '580.000',
      status: 'DRAFT',
    });
    await db.query(
      `INSERT INTO item_costs
         (tenant_id, company_id, item_id, pool_warehouse_id, total_qty, total_value, avg_cost, updated_at)
       VALUES (?, ?, ?, 0, 10, 120, 12, CURRENT_TIMESTAMP(3))`,
      [tenantA.tenantId, tenantA.companyId, itemId],
    );

    const priceHints = (token: string, body: object) =>
      api().post('/api/v1/purchases/price-hints').set(auth(token)).send(body);
    const ownerHints = await priceHints(tenantA.token, {
      lines: [{ itemId, itemUnitId: packItemUnitId }, { itemId }],
      supplierId: supplierOne.body.id,
      warehouseId: warehouseResponse.body.id,
    });
    expect(ownerHints.status).toBe(200);
    expect(ownerHints.body.lines).toHaveLength(2);
    expect(ownerHints.body.lines[0]).toMatchObject({
      itemId,
      itemUnitId: packItemUnitId,
      lastPurchase: {
        unitPrice: '60',
        unitPriceInclTax: '69.6',
        date: '2026-02-01',
        supplierName: 'المورد الثاني',
        supplierNameEn: 'Supplier Two',
        invoiceDocNo: latestInvoiceNo,
      },
      lastFromSupplier: {
        unitPrice: '24',
        unitPriceInclTax: '27.84',
        date: '2026-01-15',
        supplierName: 'المورد الأول',
        supplierNameEn: 'Supplier One',
      },
      avgCost: '72',
    });
    expect(ownerHints.body.lines[1]).toMatchObject({
      itemId,
      itemUnitId: null,
      lastPurchase: { unitPrice: '10', unitPriceInclTax: '11.6', date: '2026-02-01' },
      lastFromSupplier: { unitPrice: '4', unitPriceInclTax: '4.64', date: '2026-01-15' },
      avgCost: '12',
    });

    const explicitBaseUnitHints = await priceHints(tenantA.token, {
      lines: [{ itemId, itemUnitId: baseItemUnitId }],
    });
    expect(explicitBaseUnitHints.status).toBe(200);
    expect(explicitBaseUnitHints.body.lines[0]).toMatchObject({
      itemId,
      itemUnitId: baseItemUnitId,
      lastPurchase: { unitPrice: '20', unitPriceInclTax: '23.2' },
      avgCost: '24',
    });

    const baseOnlyHints = await priceHints(tenantA.token, { lines: [{ itemId: baseOnlyItemId }] });
    expect(baseOnlyHints.status).toBe(200);
    expect(baseOnlyHints.body.lines[0]).toMatchObject({
      itemId: baseOnlyItemId,
      itemUnitId: null,
      lastPurchase: { unitPrice: '5', unitPriceInclTax: '5.8', date: '2026-01-05' },
      avgCost: null,
    });

    const mixedUnitHints = await priceHints(tenantA.token, {
      lines: [{ itemId: baseOnlyItemId, itemUnitId: packItemUnitId }, { itemId: baseOnlyItemId }],
    });
    expect(mixedUnitHints.status).toBe(200);
    expect(mixedUnitHints.body.lines[0]).toMatchObject({
      itemId: baseOnlyItemId,
      itemUnitId: packItemUnitId,
      lastPurchase: null,
      lastFromSupplier: null,
      avgCost: null,
    });
    expect(mixedUnitHints.body.lines[1]).toMatchObject({
      itemId: baseOnlyItemId,
      itemUnitId: null,
      lastPurchase: { unitPrice: '5' },
    });

    const bothSupplierHints = await priceHints(tenantA.token, {
      lines: [{ itemId, itemUnitId: packItemUnitId }],
      supplierId: supplierTwo.body.id,
    });
    expect(bothSupplierHints.status).toBe(200);
    expect(bothSupplierHints.body.lines[0].lastFromSupplier).toMatchObject({
      unitPrice: '60',
      unitPriceInclTax: '69.6',
      date: '2026-02-01',
      supplierName: 'المورد الثاني',
    });

    const member = await addMember(BASE, tenantA.token, {
      email: `price-hints-branch-${RUN}@test.dev`,
      roleCode: 'ACCOUNTANT',
      password: PASS,
      branchIds: [mainBranch!.id.toString()],
      defaultBranchId: mainBranch!.id.toString(),
      tenantId: tenantA.tenantId.toString(),
    });
    const branchHints = await priceHints(member.token, {
      lines: [{ itemId, itemUnitId: packItemUnitId }],
      supplierId: supplierTwo.body.id,
      warehouseId: warehouseResponse.body.id,
    });
    expect(branchHints.status).toBe(200);
    expect(branchHints.body.lines[0]).toMatchObject({
      lastPurchase: {
        unitPrice: '24',
        date: '2026-01-15',
        supplierName: 'المورد الأول',
      },
      lastFromSupplier: null,
      avgCost: '72',
    });

    const tenantBLookup = await priceHints(tenantB.token, { lines: [{ itemId }] });
    expect(tenantBLookup.status).toBe(404);
  }, 60_000);
});
