import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { Decimal } from 'decimal.js';
import mariadb, { type Connection } from 'mariadb';
import request from 'supertest';
import { testDatabaseUrl, TEST_DB_NAME } from './support/test-db.js';

const API_PORT = 3627;
const BASE = `http://127.0.0.1:${API_PORT}`;
const RUN = Date.now().toString(36);
const PASS = 'test-password-123';

let server: ChildProcess;
let db: Connection;

const api = () => request(BASE);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const key = () => `draft-edit-${RUN}-${Math.random().toString(36).slice(2)}`;

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await api().get('/api/v1/health')).status === 200) return;
    } catch {
      // The API is still starting.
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

describe('draft document editing', () => {
  let token = '';
  let tokenB = '';
  let tenantId: bigint;
  let companyId: bigint;
  let warehouseId = '';
  let secondWarehouseId = '';
  let pcsId = '';
  let customerId = '';
  let supplierId = '';

  async function register(label: string) {
    const name = `Draft edit ${label} ${RUN}`;
    const res = await api().post('/api/v1/auth/register').send({
      tenantName: name,
      ownerName: 'Owner',
      email: `draft-edit-${label.toLowerCase()}-${RUN}@test.dev`,
      password: PASS,
    });
    expect(res.status).toBe(201);
    const [tenant] = (await db.query(
      'SELECT t.id AS tenantId, c.id AS companyId FROM tenants t JOIN companies c ON c.tenant_id = t.id WHERE t.name = ?',
      [name],
    )) as { tenantId: bigint; companyId: bigint }[];
    return { token: res.body.accessToken as string, tenantId: tenant.tenantId, companyId: tenant.companyId };
  }

  async function create(kind: string, body: object) {
    const res = await api().post(`/api/v1/${kind}`).set(auth(token)).send(body);
    if (res.status !== 201) throw new Error(`create ${kind} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; lines: { id: string; qty?: string }[]; grandTotal?: string };
  }

  async function post(kind: string, id: string) {
    return api().post(`/api/v1/${kind}/${id}/post`).set(auth(token)).set('Idempotency-Key', key());
  }

  async function createAndPost(kind: string, body: object) {
    const draft = await create(kind, body);
    const res = await post(kind, draft.id);
    if (res.status !== 201) throw new Error(`post ${kind} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; lines: { id: string; qty?: string }[]; grandTotal?: string };
  }

  async function item(code: string) {
    const res = await api().post('/api/v1/items').set(auth(token)).send({ code, nameAr: code, baseUnitId: pcsId });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  async function onHand(itemId: string, whId = warehouseId) {
    const [row] = (await db.query(
      'SELECT qty_on_hand AS qty FROM stock_balances WHERE tenant_id = ? AND item_id = ? AND warehouse_id = ?',
      [tenantId, itemId, whId],
    )) as { qty: string }[];
    return new Decimal(row?.qty ?? 0).toString();
  }

  async function assertConsistent() {
    const verify = await api().get('/api/v1/stock/verify').set(auth(token));
    expect(verify.status).toBe(200);
    expect(verify.body.mismatches).toEqual([]);
    expect(verify.body.inventoryAccountBalance).toBe(verify.body.stockValue);
    const tb = await api().get('/api/v1/reports/trial-balance').set(auth(token));
    expect(tb.status).toBe(200);
    expect(tb.body.balanced).toBe(true);
  }

  async function assertUpdateAudit(action: string, entityType: string, entityId: string) {
    const rows = (await db.query(
      `SELECT CAST(before_json AS CHAR) AS before_json
         FROM audit_logs
        WHERE tenant_id = ? AND action = ? AND entity_type = ? AND entity_id = ?
        ORDER BY id DESC LIMIT 1`,
      [tenantId, action, entityType, entityId],
    )) as { before_json: string | null }[];
    expect(rows).toHaveLength(1);
    const before = JSON.parse(rows[0].before_json ?? '{}') as {
      [key: string]: unknown;
      lines: { [key: string]: unknown }[];
    };
    expect(Array.isArray(before.lines)).toBe(true);
    expect(typeof before.lines[0].itemId).toBe('string');
    if (entityType.endsWith('_return')) {
      expect(typeof before.originalInvoiceId).toBe('string');
      expect(typeof before.lines[0].originalLineId).toBe('string');
    }
    if (entityType === 'stock_adjustment') {
      expect(typeof before.warehouseId).toBe('string');
      expect(before.adjustmentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    if (entityType === 'stock_transfer') {
      expect(typeof before.fromWarehouseId).toBe('string');
      expect(typeof before.toWarehouseId).toBe('string');
      expect(before.transferDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  }

  const returnBody = (invoiceId: string, lineId: string, qty: string, date: string) => ({
    returnDate: date,
    originalInvoiceId: invoiceId,
    refundType: 'CREDIT',
    lines: [{ originalLineId: lineId, qty }],
  });

  it('sets up tenants, fiscal year, warehouses, units and parties', async () => {
    ({ token, tenantId, companyId } = await register('A'));
    ({ token: tokenB } = await register('B'));
    const fiscalYear = await api().post('/api/v1/fiscal-years').set(auth(token)).send({
      code: `FY${RUN}`,
      startDate: '2025-01-01',
      endDate: '2025-12-31',
    });
    expect(fiscalYear.status).toBe(201);
    warehouseId = (await api().post('/api/v1/warehouses').set(auth(token)).send({ code: `W1${RUN}`, nameAr: 'W1' })).body.id;
    const now = new Date();
    const inserted = (await db.query(
      'INSERT INTO warehouses (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [tenantId, companyId, `W2${RUN}`, 'W2', now, now],
    )) as { insertId: bigint };
    secondWarehouseId = String(inserted.insertId);
    const units = (await api().get('/api/v1/units').set(auth(token))).body as { id: string; code: string }[];
    pcsId = units.find((unit) => unit.code === 'PCS')!.id;
    customerId = (await api().post('/api/v1/parties').set(auth(token)).send({
      code: `C${RUN}`,
      nameAr: 'Customer',
      partyType: 'CUSTOMER',
    })).body.id;
    supplierId = (await api().post('/api/v1/parties').set(auth(token)).send({
      code: `S${RUN}`,
      nameAr: 'Supplier',
      partyType: 'SUPPLIER',
    })).body.id;
  });

  it('edits a sales return, enforces remaining quantity, and posts the edited quantity', async () => {
    const itemId = await item(`SR${RUN}`);
    await createAndPost('purchase-invoices', {
      invoiceDate: '2025-01-02',
      supplierId,
      warehouseId,
      paymentType: 'CREDIT',
      lines: [{ itemId, qty: '10', unitCost: '2' }],
    });
    const sale = await createAndPost('sales-invoices', {
      invoiceDate: '2025-01-03',
      customerId,
      warehouseId,
      paymentType: 'CREDIT',
      lines: [{ itemId, qty: '3', unitPrice: '5' }],
    });
    const draft = await create('sales-returns', returnBody(sale.id, sale.lines[0].id, '1', '2025-01-04'));
    const body = returnBody(sale.id, sale.lines[0].id, '2', '2025-01-05');
    const [updated, hidden, hiddenUpdate] = await Promise.all([
      api().put(`/api/v1/sales-returns/${draft.id}`).set(auth(token)).send(body),
      api().get(`/api/v1/sales-returns/${draft.id}`).set(auth(tokenB)),
      api().put(`/api/v1/sales-returns/${draft.id}`).set(auth(tokenB)).send(body),
    ]);
    expect(updated.status).toBe(200);
    await assertUpdateAudit('sales_return.update_draft', 'sales_return', draft.id);
    expect(hidden.status).toBe(404);
    expect(hiddenUpdate.status).toBe(404);
    expect((await api().get(`/api/v1/sales-returns/${draft.id}`).set(auth(token))).body.returnDate).toContain('2025-01-05');
    expect(updated.body.lines[0].qty).toBe('2');
    expect(new Decimal(updated.body.grandTotal).eq(updated.body.lines.reduce(
      (total: Decimal, line: { lineTotal: string }) => total.plus(line.lineTotal),
      new Decimal(0),
    ))).toBe(true);
    const posted = await post('sales-returns', draft.id);
    expect(posted.status).toBe(201);
    expect(await onHand(itemId)).toBe('9');
    expect((await api().put(`/api/v1/sales-returns/${draft.id}`).set(auth(token)).send(body)).status).toBe(409);
    const remainingDraft = await create('sales-returns', returnBody(sale.id, sale.lines[0].id, '1', '2025-01-06'));
    const over = await api().put(`/api/v1/sales-returns/${remainingDraft.id}`).set(auth(token))
      .send(returnBody(sale.id, sale.lines[0].id, '2', '2025-01-07'));
    expect(over.status).toBe(400);
    await assertConsistent();
  });

  it('edits a purchase return and posts the edited quantity', async () => {
    const itemId = await item(`PR${RUN}`);
    const invoice = await createAndPost('purchase-invoices', {
      invoiceDate: '2025-02-02',
      supplierId,
      warehouseId,
      paymentType: 'CREDIT',
      lines: [{ itemId, qty: '6', unitCost: '4' }],
    });
    const draft = await create('purchase-returns', {
      ...returnBody(invoice.id, invoice.lines[0].id, '1', '2025-02-03'),
      warehouseId,
    });
    const body = { ...returnBody(invoice.id, invoice.lines[0].id, '2', '2025-02-04'), warehouseId };
    const [updated, hidden, hiddenUpdate] = await Promise.all([
      api().put(`/api/v1/purchase-returns/${draft.id}`).set(auth(token)).send(body),
      api().get(`/api/v1/purchase-returns/${draft.id}`).set(auth(tokenB)),
      api().put(`/api/v1/purchase-returns/${draft.id}`).set(auth(tokenB)).send(body),
    ]);
    expect(updated.status).toBe(200);
    await assertUpdateAudit('purchase_return.update_draft', 'purchase_return', draft.id);
    expect(hidden.status).toBe(404);
    expect(hiddenUpdate.status).toBe(404);
    expect(updated.body.lines[0].qty).toBe('2');
    expect(new Decimal(updated.body.grandTotal).eq(updated.body.lines.reduce(
      (total: Decimal, line: { lineTotal: string }) => total.plus(line.lineTotal),
      new Decimal(0),
    ))).toBe(true);
    expect((await post('purchase-returns', draft.id)).status).toBe(201);
    expect(await onHand(itemId)).toBe('4');
    expect((await api().put(`/api/v1/purchase-returns/${draft.id}`).set(auth(token)).send(body)).status).toBe(409);
    const remainingDraft = await create('purchase-returns', {
      ...returnBody(invoice.id, invoice.lines[0].id, '1', '2025-02-05'),
      warehouseId,
    });
    const over = await api().put(`/api/v1/purchase-returns/${remainingDraft.id}`).set(auth(token)).send({
      ...returnBody(invoice.id, invoice.lines[0].id, '5', '2025-02-06'),
      warehouseId,
    });
    expect(over.status).toBe(400);
    await assertConsistent();
  });

  it('edits a stock adjustment and posts the edited quantity', async () => {
    const itemId = await item(`AD${RUN}`);
    const draft = await create('stock-adjustments', {
      adjustmentDate: '2025-03-02',
      adjustmentType: 'IN',
      warehouseId,
      lines: [{ itemId, qty: '2', unitCost: '3' }],
    });
    const body = {
      adjustmentDate: '2025-03-03',
      adjustmentType: 'IN',
      warehouseId,
      lines: [{ itemId, qty: '4', unitCost: '3' }],
    };
    const [updated, hidden, hiddenUpdate] = await Promise.all([
      api().put(`/api/v1/stock-adjustments/${draft.id}`).set(auth(token)).send(body),
      api().get(`/api/v1/stock-adjustments/${draft.id}`).set(auth(tokenB)),
      api().put(`/api/v1/stock-adjustments/${draft.id}`).set(auth(tokenB)).send(body),
    ]);
    expect(updated.status).toBe(200);
    await assertUpdateAudit('stock_adjustment.update_draft', 'stock_adjustment', draft.id);
    expect(hidden.status).toBe(404);
    expect(hiddenUpdate.status).toBe(404);
    expect(updated.body.adjustmentDate).toContain('2025-03-03');
    expect(new Decimal(updated.body.lines[0].qtyIn).eq(4)).toBe(true);
    expect(new Decimal(updated.body.lines[0].qtyOut).eq(0)).toBe(true);
    expect((await post('stock-adjustments', draft.id)).status).toBe(201);
    expect(await onHand(itemId)).toBe('4');
    expect((await api().put(`/api/v1/stock-adjustments/${draft.id}`).set(auth(token)).send(body)).status).toBe(409);
    await assertConsistent();
  });

  it('edits a stock transfer and posts the edited quantity', async () => {
    const itemId = await item(`TR${RUN}`);
    await createAndPost('stock-adjustments', {
      adjustmentDate: '2025-04-02',
      adjustmentType: 'IN',
      warehouseId,
      lines: [{ itemId, qty: '10', unitCost: '3' }],
    });
    const draft = await create('stock-transfers', {
      transferDate: '2025-04-03',
      fromWarehouseId: warehouseId,
      toWarehouseId: secondWarehouseId,
      lines: [{ itemId, qty: '1' }],
    });
    const body = {
      transferDate: '2025-04-04',
      fromWarehouseId: warehouseId,
      toWarehouseId: secondWarehouseId,
      lines: [{ itemId, qty: '3' }],
    };
    const [updated, hidden, hiddenUpdate] = await Promise.all([
      api().put(`/api/v1/stock-transfers/${draft.id}`).set(auth(token)).send(body),
      api().get(`/api/v1/stock-transfers/${draft.id}`).set(auth(tokenB)),
      api().put(`/api/v1/stock-transfers/${draft.id}`).set(auth(tokenB)).send(body),
    ]);
    expect(updated.status).toBe(200);
    await assertUpdateAudit('stock_transfer.update_draft', 'stock_transfer', draft.id);
    expect(hidden.status).toBe(404);
    expect(hiddenUpdate.status).toBe(404);
    expect(updated.body.transferDate).toContain('2025-04-04');
    expect(updated.body.lines[0].qty).toBe('3');
    expect((await post('stock-transfers', draft.id)).status).toBe(201);
    expect(await onHand(itemId)).toBe('7');
    expect(await onHand(itemId, secondWarehouseId)).toBe('3');
    expect((await api().put(`/api/v1/stock-transfers/${draft.id}`).set(auth(token)).send(body)).status).toBe(409);
    await assertConsistent();
  });
});
