import 'dotenv/config';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { once } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import mariadb, { type Connection } from 'mariadb';
import { testDatabaseUrl, TEST_DB_NAME } from './support/test-db.js';

const API_DIR = path.resolve(import.meta.dirname, '..', '..');
const RUN = Date.now().toString(36);
const PASSWORD = 'tenant-modules-test-password';
const DEFAULT_MODULES = ['INVENTORY', 'TRADE', 'PAYROLL'];

let apiPort = 0;
let server: ChildProcess | undefined;
let databaseUrl = '';
let db: Connection;
let adminToken = '';
let ownerAToken = '';
let ownerBToken = '';
let tenantA = '';
let tenantB = '';
let ownerAEmail = '';
let registrationCount = 0;

function api() {
  return request(`http://127.0.0.1:${apiPort}`);
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await api().get('/api/v1/health')).status === 200) return;
    } catch {
      // The API is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Tenant modules API did not become healthy');
}

async function register(tag: string) {
  const email = `tenant-modules-${tag}-${RUN}@test.dev`;
  const response = await api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', `198.51.100.${++registrationCount}`)
    .send({ tenantName: `Tenant modules ${tag} ${RUN}`, ownerName: `Owner ${tag}`, email, password: PASSWORD });
  expect(response.status).toBe(201);
  const token = response.body.accessToken as string;
  const me = await api().get('/api/v1/me').set(auth(token));
  expect(me.status).toBe(200);
  return { token, email, tenantId: me.body.currentTenant.tenantId as string, me: me.body };
}

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

beforeAll(async () => {
  databaseUrl = testDatabaseUrl();
  apiPort = await freePort();
  server = spawn('node', ['dist/main.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      TENANCY_MODE: 'shared',
      API_PORT: String(apiPort),
      NODE_ENV: 'test',
      SIGNUP_APPROVAL: 'false',
      EINVOICE_WORKER: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (data) => process.stderr.write(`[tenant-modules-api] ${data}`));

  const url = new URL(databaseUrl);
  db = await mariadb.createConnection({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: TEST_DB_NAME,
  });
  await waitForHealth();

  const ownerA = await register('a');
  ownerAToken = ownerA.token;
  tenantA = ownerA.tenantId;
  ownerAEmail = ownerA.email;
  expect(ownerA.me.currentTenant.modules).toEqual(DEFAULT_MODULES);

  const ownerB = await register('b');
  ownerBToken = ownerB.token;
  tenantB = ownerB.tenantId;
  expect(ownerB.me.currentTenant.modules).toEqual(DEFAULT_MODULES);

  const platform = await register('platform');
  await db.query('UPDATE users SET is_platform_admin = 1 WHERE email = ?', [platform.email]);
  const login = await api().post('/api/v1/auth/login').send({ email: platform.email, password: PASSWORD });
  expect(login.status).toBe(200);
  adminToken = login.body.accessToken as string;
}, 60_000);

afterAll(async () => {
  if (server) {
    server.kill('SIGTERM');
    await once(server, 'exit').catch(() => undefined);
  }
  await db?.end();
});

describe('tenant modules (shared tenancy)', () => {
  it('backfills legacy rows, gates disabled modules, audits admin updates, and preserves tenant isolation', async () => {
    const forbidden = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(ownerAToken))
      .send({ modules: [] });
    expect([forbidden.status, forbidden.body.error.code]).toEqual([403, 'FORBIDDEN']);

    const empty = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(adminToken))
      .send({ modules: [] });
    expect(empty.status).toBe(200);
    expect(
      await db.query('SELECT module FROM tenant_modules WHERE tenant_id = ?', [tenantA]),
    ).toHaveLength(0);
    expect((await api().get('/api/v1/me').set(auth(ownerAToken))).body.currentTenant.modules).toEqual([]);

    const detail = await api().get(`/api/v1/admin/tenants/${tenantA}`).set(auth(adminToken));
    expect(detail.body.modules).toEqual([]);
    const list = await api().get('/api/v1/admin/tenants?page=1&pageSize=100').set(auth(adminToken));
    expect(list.body.items.find((tenant: { id: string }) => tenant.id === tenantA).modules).toEqual([]);

    const disabled = await Promise.all([
      api().get('/api/v1/items').set(auth(ownerAToken)),
      api().get('/api/v1/sales-returns').set(auth(ownerAToken)),
      api().get('/api/v1/payroll/employees').set(auth(ownerAToken)),
      api().get('/api/v1/reports/sales-summary?from=2026-01-01&to=2026-01-31').set(auth(ownerAToken)),
    ]);
    expect(disabled.map((response) => [response.status, response.body.error.code])).toEqual(
      Array.from({ length: 4 }, () => [403, 'MODULE_NOT_ENABLED']),
    );
    expect((await api().get('/api/v1/journal-entries').set(auth(ownerAToken))).status).toBe(200);
    expect((await api().get('/api/v1/reports/balance-sheet?asOf=2026-01-31').set(auth(ownerAToken))).status).toBe(200);

    const dashboard = await api().get('/api/v1/dashboard/summary').set(auth(ownerAToken));
    expect(dashboard.status).toBe(200);
    expect(dashboard.body).not.toHaveProperty('salesToday');
    expect(dashboard.body).not.toHaveProperty('salesMonth');
    expect(dashboard.body).not.toHaveProperty('receivables');
    expect(dashboard.body).not.toHaveProperty('belowMinimum');
    expect(dashboard.body.monthly).toEqual([]);
    expect(dashboard.body.drafts).not.toHaveProperty('salesInvoices');
    expect(dashboard.body.drafts).not.toHaveProperty('purchaseInvoices');
    expect(dashboard.body.drafts).toHaveProperty('journalEntries');
    expect(dashboard.body.drafts).toHaveProperty('receipts');

    const tenantBItems = await api().get('/api/v1/items').set(auth(ownerBToken));
    const tenantBSales = await api().get('/api/v1/sales-invoices').set(auth(ownerBToken));
    const tenantBPayroll = await api().get('/api/v1/payroll/employees').set(auth(ownerBToken));
    expect([tenantBItems.status, tenantBSales.status, tenantBPayroll.status]).toEqual([200, 200, 200]);
    expect((await api().get('/api/v1/me').set(auth(ownerBToken))).body.currentTenant.modules).toEqual(DEFAULT_MODULES);
    const enabledDashboard = await api().get('/api/v1/dashboard/summary').set(auth(ownerBToken));
    expect(enabledDashboard.body.drafts).toHaveProperty('salesInvoices');
    expect(enabledDashboard.body.drafts).toHaveProperty('purchaseInvoices');

    const trade = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(adminToken))
      .send({ modules: ['TRADE'] });
    expect([trade.status, trade.body.modules]).toEqual([200, ['INVENTORY', 'TRADE']]);
    expect(
      await db.query(
        'SELECT module FROM tenant_modules WHERE tenant_id = ? ORDER BY module',
        [tenantA],
      ),
    ).toEqual([{ module: 'INVENTORY' }, { module: 'TRADE' }]);
    expect((await api().get('/api/v1/items').set(auth(ownerAToken))).status).toBe(200);
    expect((await api().get('/api/v1/sales-invoices').set(auth(ownerAToken))).status).toBe(200);

    const invalidDisable = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(adminToken))
      .send({ modules: ['TRADE'] });
    expect([invalidDisable.status, invalidDisable.body.error.code]).toEqual([400, 'VALIDATION']);

    const auditRows = (await db.query(
      "SELECT before_json, after_json FROM audit_logs WHERE action = 'tenant.modules.update' AND entity_id = ? ORDER BY id ASC",
      [tenantA],
    )) as { before_json: unknown; after_json: unknown }[];
    expect(auditRows).toHaveLength(2);
    expect(parseJson(auditRows[0]!.before_json)).toMatchObject({ modules: DEFAULT_MODULES });
    expect(parseJson(auditRows[0]!.after_json)).toMatchObject({ modules: [] });
    expect(parseJson(auditRows[1]!.before_json)).toMatchObject({ modules: [] });
    expect(parseJson(auditRows[1]!.after_json)).toMatchObject({ modules: ['INVENTORY', 'TRADE'] });

    const migrationDir = readdirSync(path.join(API_DIR, 'prisma', 'migrations')).find((name) => name.endsWith('_tenant_modules'));
    expect(migrationDir).toBeDefined();
    const migration = readFileSync(path.join(API_DIR, 'prisma', 'migrations', migrationDir!, 'migration.sql'), 'utf8');
    expect(migration).toContain("WHERE `status` <> 'PENDING_APPROVAL'");
    const backfills = migration.match(/INSERT INTO `tenant_modules`[\s\S]*?;/g) ?? [];
    expect(backfills.length).toBeGreaterThan(0);

    await db.query('DELETE FROM tenant_modules');
    await db.query("UPDATE tenants SET status = 'PENDING_APPROVAL' WHERE id = ?", [tenantA]);
    for (const statement of backfills) await db.query(statement);
    expect(
      await db.query('SELECT module FROM tenant_modules WHERE tenant_id = ? ORDER BY module', [tenantA]),
    ).toHaveLength(0);
    expect(
      await db.query('SELECT module FROM tenant_modules WHERE tenant_id = ? ORDER BY module', [tenantB]),
    ).toEqual([{ module: 'INVENTORY' }, { module: 'TRADE' }, { module: 'PAYROLL' }]);
    await db.query("UPDATE tenants SET status = 'TRIAL' WHERE id = ?", [tenantA]);

    const emails = await db.query('SELECT email FROM users WHERE email = ?', [ownerAEmail]);
    expect(emails).toHaveLength(1);
    expect(tenantA).not.toBe(tenantB);
  }, 60_000);

  it('allows treasury invoice lookups when TRADE is disabled but keeps other sales routes gated', async () => {
    const enabled = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(adminToken))
      .send({ modules: ['INVENTORY', 'TRADE'] });
    expect([enabled.status, enabled.body.modules]).toEqual([200, ['INVENTORY', 'TRADE']]);

    const customerResponse = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TMC-${RUN}`, nameAr: `Treasury customer ${RUN}`, partyType: 'CUSTOMER' });
    expect(customerResponse.status).toBe(201);
    const otherCustomerResponse = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TMO-${RUN}`, nameAr: `Other customer ${RUN}`, partyType: 'CUSTOMER' });
    expect(otherCustomerResponse.status).toBe(201);
    const supplierResponse = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TMS-${RUN}`, nameAr: `Treasury supplier ${RUN}`, partyType: 'SUPPLIER' });
    expect(supplierResponse.status).toBe(201);
    const otherSupplierResponse = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TMO-S-${RUN}`, nameAr: `Other supplier ${RUN}`, partyType: 'SUPPLIER' });
    expect(otherSupplierResponse.status).toBe(201);

    const warehouseResponse = await api()
      .post('/api/v1/warehouses')
      .set(auth(ownerAToken))
      .send({ code: `TM-W-${RUN}`, nameAr: `Treasury warehouse ${RUN}` });
    expect(warehouseResponse.status).toBe(201);
    const companies = (await db.query('SELECT id FROM companies WHERE tenant_id = ? ORDER BY id LIMIT 1', [tenantA])) as {
      id: bigint;
    }[];
    expect(companies).toHaveLength(1);

    const createSalesInvoice = async (customerId: string, status: 'DRAFT' | 'POSTED', paidAmount: string) => {
      const result = await db.query(
        `INSERT INTO sales_invoices
         (tenant_id, company_id, invoice_date, customer_id, warehouse_id, payment_type, status,
            net_total, tax_total, grand_total, paid_amount, posted_at, created_at, updated_at)
         VALUES (?, ?, '2026-01-01', ?, ?, 'CREDIT', ?, 10.000, 0.000, 10.000, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
        [
          tenantA,
          companies[0]!.id,
          customerId,
          warehouseResponse.body.id,
          status,
          paidAmount,
          status === 'POSTED' ? new Date() : null,
        ],
      );
      return String((result as { insertId: bigint }).insertId);
    };
    const createPurchaseInvoice = async (supplierId: string, status: 'DRAFT' | 'POSTED', paidAmount: string) => {
      const result = await db.query(
        `INSERT INTO purchase_invoices
         (tenant_id, company_id, invoice_date, supplier_id, payment_type, status,
            net_total, tax_total, grand_total, paid_amount, posted_at, created_at, updated_at)
         VALUES (?, ?, '2026-01-01', ?, 'CREDIT', ?, 10.000, 0.000, 10.000, ?, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
        [
          tenantA,
          companies[0]!.id,
          supplierId,
          status,
          paidAmount,
          status === 'POSTED' ? new Date() : null,
        ],
      );
      return String((result as { insertId: bigint }).insertId);
    };

    const openSalesId = await createSalesInvoice(customerResponse.body.id, 'POSTED', '2.000');
    await createSalesInvoice(customerResponse.body.id, 'POSTED', '10.000');
    await createSalesInvoice(customerResponse.body.id, 'DRAFT', '0.000');
    await createSalesInvoice(otherCustomerResponse.body.id, 'POSTED', '0.000');
    const openPurchaseId = await createPurchaseInvoice(supplierResponse.body.id, 'POSTED', '2.000');
    await createPurchaseInvoice(supplierResponse.body.id, 'POSTED', '10.000');
    await createPurchaseInvoice(supplierResponse.body.id, 'DRAFT', '0.000');
    await createPurchaseInvoice(otherSupplierResponse.body.id, 'POSTED', '0.000');

    const response = await api()
      .put(`/api/v1/admin/tenants/${tenantA}/modules`)
      .set(auth(adminToken))
      .send({ modules: ['INVENTORY'] });
    expect([response.status, response.body.modules]).toEqual([200, ['INVENTORY']]);

    const queryPage = 'open=true&sort=invoiceDate&page=1&pageSize=100';
    const [salesLookup, purchasesLookup, salesEndpoint] = await Promise.all([
      api().get(`/api/v1/sales-invoices?customerId=${customerResponse.body.id}&${queryPage}`).set(auth(ownerAToken)),
      api().get(`/api/v1/purchase-invoices?supplierId=${supplierResponse.body.id}&${queryPage}`).set(auth(ownerAToken)),
      api().get('/api/v1/sales-returns').set(auth(ownerAToken)),
    ]);
    expect([salesLookup.status, purchasesLookup.status]).toEqual([200, 200]);
    expect(salesLookup.body.items).toHaveLength(1);
    expect(salesLookup.body.items[0]).toMatchObject({
      id: openSalesId,
      status: 'POSTED',
      paymentType: 'CREDIT',
      customerId: customerResponse.body.id,
      outstanding: '8.000',
    });
    expect(purchasesLookup.body.items).toHaveLength(1);
    expect(purchasesLookup.body.items[0]).toMatchObject({
      id: openPurchaseId,
      status: 'POSTED',
      paymentType: 'CREDIT',
      supplierId: supplierResponse.body.id,
      outstanding: '8.000',
    });
    expect([salesEndpoint.status, salesEndpoint.body.error.code]).toEqual([403, 'MODULE_NOT_ENABLED']);

    const denied = await Promise.all([
      api().get('/api/v1/sales-invoices').set(auth(ownerAToken)),
      api().get('/api/v1/purchase-invoices').set(auth(ownerAToken)),
      api()
        .get(`/api/v1/sales-invoices?customerId=${customerResponse.body.id}&status=DRAFT&${queryPage}`)
        .set(auth(ownerAToken)),
      api()
        .get(`/api/v1/purchase-invoices?supplierId=${supplierResponse.body.id}&status=DRAFT&${queryPage}`)
        .set(auth(ownerAToken)),
      api()
        .get(`/api/v1/sales-invoices?customerId=${customerResponse.body.id}&open=false&sort=invoiceDate&page=1&pageSize=100`)
        .set(auth(ownerAToken)),
      api()
        .get(`/api/v1/purchase-invoices?supplierId=${supplierResponse.body.id}&open=false&sort=invoiceDate&page=1&pageSize=100`)
        .set(auth(ownerAToken)),
    ]);
    expect(denied.map((result) => [result.status, result.body.error.code])).toEqual(
      Array.from({ length: 6 }, () => [403, 'MODULE_NOT_ENABLED']),
    );

    const pageCustomer = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TM-PC-${RUN}`, nameAr: `Paged customer ${RUN}`, partyType: 'CUSTOMER' });
    expect(pageCustomer.status).toBe(201);
    const pageSupplier = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: `TM-PS-${RUN}`, nameAr: `Paged supplier ${RUN}`, partyType: 'SUPPLIER' });
    expect(pageSupplier.status).toBe(201);

    const insertSalesInvoices = async (prefix: string, count: number) => {
      const values: (string | bigint)[] = [];
      const rows = Array.from({ length: count }, (_, index) => {
        values.push(
          tenantA,
          companies[0]!.id,
          `${prefix}${String(index).padStart(3, '0')}`,
          pageCustomer.body.id,
          warehouseResponse.body.id,
        );
        return "(?, ?, NULL, ?, '2026-01-01', ?, ?, 'CREDIT', 'POSTED', 10.000, 0.000, 10.000, 0.000, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))";
      });
      await db.query(
        `INSERT INTO sales_invoices
           (tenant_id, company_id, branch_id, invoice_no, invoice_date, customer_id, warehouse_id, payment_type,
            status, net_total, tax_total, grand_total, paid_amount, posted_at, created_at, updated_at)
         VALUES ${rows.join(', ')}`,
        values,
      );
    };
    const insertPurchaseInvoices = async (prefix: string, count: number) => {
      const values: (string | bigint)[] = [];
      const rows = Array.from({ length: count }, (_, index) => {
        values.push(tenantA, companies[0]!.id, `${prefix}${String(index).padStart(3, '0')}`, pageSupplier.body.id);
        return "(?, ?, NULL, ?, '2026-01-01', ?, 'CREDIT', 'POSTED', 10.000, 0.000, 10.000, 0.000, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))";
      });
      await db.query(
        `INSERT INTO purchase_invoices
           (tenant_id, company_id, branch_id, invoice_no, invoice_date, supplier_id, payment_type, status,
            net_total, tax_total, grand_total, paid_amount, posted_at, created_at, updated_at)
         VALUES ${rows.join(', ')}`,
        values,
      );
    };

    const closedSalesPrefix = `TM-SC-${RUN}-`;
    const openSalesPrefix = `TM-SO-${RUN}-`;
    const closedPurchasePrefix = `TM-PC-${RUN}-`;
    const openPurchasePrefix = `TM-PO-${RUN}-`;
    await insertSalesInvoices(closedSalesPrefix, 100);
    await insertSalesInvoices(openSalesPrefix, 101);
    await insertPurchaseInvoices(closedPurchasePrefix, 100);
    await insertPurchaseInvoices(openPurchasePrefix, 101);

    await db.query(
      `INSERT INTO sales_returns
         (tenant_id, company_id, return_date, original_invoice_id, customer_id, warehouse_id, refund_type, status,
          net_total, tax_total, grand_total, posted_at, created_at, updated_at)
       SELECT tenant_id, company_id, '2026-01-02', id, customer_id, warehouse_id, 'CREDIT', 'POSTED',
              10.000, 0.000, 10.000, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
         FROM sales_invoices
        WHERE tenant_id = ? AND company_id = ? AND invoice_no LIKE ?`,
      [tenantA, companies[0]!.id, `${closedSalesPrefix}%`],
    );
    await db.query(
      `INSERT INTO purchase_returns
         (tenant_id, company_id, return_date, original_invoice_id, supplier_id, warehouse_id, refund_type, status,
          net_total, tax_total, grand_total, posted_at, created_at, updated_at)
       SELECT tenant_id, company_id, '2026-01-02', id, supplier_id, NULL, 'CREDIT', 'POSTED',
              10.000, 0.000, 10.000, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
         FROM purchase_invoices
        WHERE tenant_id = ? AND company_id = ? AND invoice_no LIKE ?`,
      [tenantA, companies[0]!.id, `${closedPurchasePrefix}%`],
    );

    const pageQuery = (page: number) => `open=true&sort=invoiceDate&page=${page}&pageSize=100`;
    const [salesPage1, salesPage2, purchasesPage1, purchasesPage2] = await Promise.all([
      api().get(`/api/v1/sales-invoices?customerId=${pageCustomer.body.id}&${pageQuery(1)}`).set(auth(ownerAToken)),
      api().get(`/api/v1/sales-invoices?customerId=${pageCustomer.body.id}&${pageQuery(2)}`).set(auth(ownerAToken)),
      api().get(`/api/v1/purchase-invoices?supplierId=${pageSupplier.body.id}&${pageQuery(1)}`).set(auth(ownerAToken)),
      api().get(`/api/v1/purchase-invoices?supplierId=${pageSupplier.body.id}&${pageQuery(2)}`).set(auth(ownerAToken)),
    ]);
    expect([salesPage1.status, salesPage2.status, purchasesPage1.status, purchasesPage2.status]).toEqual([
      200, 200, 200, 200,
    ]);
    for (const page of [salesPage1.body, salesPage2.body, purchasesPage1.body, purchasesPage2.body]) {
      expect(page.total).toBe(101);
    }
    expect(salesPage1.body.items).toHaveLength(100);
    expect(salesPage2.body.items).toHaveLength(1);
    expect(purchasesPage1.body.items).toHaveLength(100);
    expect(purchasesPage2.body.items).toHaveLength(1);
    expect(salesPage1.body.items.every((item: { outstanding: string }) => item.outstanding === '10.000')).toBe(true);
    expect(salesPage2.body.items[0].outstanding).toBe('10.000');
    expect(purchasesPage1.body.items.every((item: { outstanding: string }) => item.outstanding === '10.000')).toBe(true);
    expect(purchasesPage2.body.items[0].outstanding).toBe('10.000');
    expect(salesPage1.body.items.every((item: { invoiceNo: string }) => item.invoiceNo.startsWith(openSalesPrefix))).toBe(true);
    expect(salesPage2.body.items[0].invoiceNo).toBe(`${openSalesPrefix}100`);
    expect(
      purchasesPage1.body.items.every((item: { invoiceNo: string }) => item.invoiceNo.startsWith(openPurchasePrefix)),
    ).toBe(true);
    expect(purchasesPage2.body.items[0].invoiceNo).toBe(`${openPurchasePrefix}100`);
  }, 60_000);
});
