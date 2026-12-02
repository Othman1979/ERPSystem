import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { Decimal } from 'decimal.js';
import mariadb, { type Connection } from 'mariadb';
import request from 'supertest';
import { addMember } from './support/members.js';
import { testDatabaseUrl, TEST_DB_NAME } from './support/test-db.js';

const API_PORT = 3793;
const BASE = `http://127.0.0.1:${API_PORT}`;
const RUN = Date.now().toString(36);
const PASS = 'test-password-123';
const CURRENT_YEAR = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Amman',
  year: 'numeric',
}).format(new Date());

let server: ChildProcess;
let db: Connection;
const api = () => request(BASE);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const idem = () => ({ 'Idempotency-Key': `price-${RUN}-${Math.random().toString(36).slice(2)}` });

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await api().get('/api/v1/health')).status === 200) return;
    } catch {
      // The test server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('API did not become healthy in time');
}

async function expectStatus<T>(res: request.Response, status: number, label: string): Promise<T> {
  if (res.status !== status) throw new Error(`${label}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

async function registerTenant(name: string, email: string) {
  const registered = await expectStatus<{ accessToken: string }>(
    await api().post('/api/v1/auth/register').send({ tenantName: name, ownerName: 'Owner', email, password: PASS }),
    201,
    'register tenant',
  );
  await db.query("UPDATE tenants SET plan_id = (SELECT id FROM plans WHERE code = 'PRO') WHERE name = ?", [name]);
  await expectStatus(
    await api().post('/api/v1/fiscal-years').set(auth(registered.accessToken)).send({
      code: '2025',
      startDate: '2025-01-01',
      endDate: '2025-12-31',
    }),
    201,
    'create fiscal year',
  );
  if (CURRENT_YEAR !== '2025') {
    await expectStatus(
      await api().post('/api/v1/fiscal-years').set(auth(registered.accessToken)).send({
        code: CURRENT_YEAR,
        startDate: `${CURRENT_YEAR}-01-01`,
        endDate: `${CURRENT_YEAR}-12-31`,
      }),
      201,
      'create current fiscal year',
    );
  }
  await expectStatus(
    await api().patch('/api/v1/company').set(auth(registered.accessToken)).send({ consignmentEnabled: true }),
    200,
    'enable consignment',
  );
  const ids = (await db.query(
    `SELECT t.id AS tenantId, c.id AS companyId
       FROM tenants t JOIN companies c ON c.tenant_id = t.id
      WHERE t.name = ?`,
    [name],
  )) as { tenantId: bigint; companyId: bigint }[];
  const token = registered.accessToken;
  const units = await api().get('/api/v1/units').set(auth(token));
  const unitId = (units.body as { id: string; code: string }[]).find((unit) => unit.code === 'PCS')!.id;
  const taxes = await api().get('/api/v1/tax-categories').set(auth(token));
  const taxId = (taxes.body as { id: string; rate: string }[]).find((tax) => new Decimal(tax.rate).eq(16))!.id;
  const supplier = await expectStatus<{ id: string }>(
    await api().post('/api/v1/parties').set(auth(token)).send({
      code: `S-${RUN}`,
      nameAr: 'مورد',
      partyType: 'SUPPLIER',
    }),
    201,
    'create supplier',
  );
  const customer = await expectStatus<{ id: string }>(
    await api().post('/api/v1/parties').set(auth(token)).send({
      code: `C-${RUN}`,
      nameAr: 'عميل',
      partyType: 'CUSTOMER',
    }),
    201,
    'create customer',
  );
  const warehouse = await expectStatus<{ id: string }>(
    await api().post('/api/v1/warehouses').set(auth(token)).send({
      code: `CW-${RUN}`,
      nameAr: 'مستودع مؤقت',
      consignmentSupplierId: supplier.id,
    }),
    201,
    'create temporary warehouse',
  );
  const ownedWarehouse = await expectStatus<{ id: string }>(
    await api().post('/api/v1/warehouses').set(auth(token)).send({ code: `OW-${RUN}`, nameAr: 'مملوك' }),
    201,
    'create owned warehouse',
  );
  const item = await expectStatus<{ id: string }>(
    await api().post('/api/v1/items').set(auth(token)).send({
      code: `I-${RUN}`,
      nameAr: 'سترة',
      baseUnitId: unitId,
      taxCategoryId: taxId,
    }),
    201,
    'create item',
  );
  const accounts = await api().get('/api/v1/accounts').set(auth(token));
  const accountRows: { id: string; controlType?: string; children?: unknown[] }[] = [];
  const collectAccounts = (rows: typeof accountRows) => {
    for (const account of rows) {
      accountRows.push(account);
      if (account.children) collectAccounts(account.children as typeof accountRows);
    }
  };
  collectAccounts(accounts.body as typeof accountRows);
  const cashAccount = accountRows.find((account) => account.controlType === 'CASH');
  if (!cashAccount) throw new Error('cash account mapping is missing');
  return {
    token,
    tenantId: ids[0]!.tenantId,
    companyId: ids[0]!.companyId,
    supplierId: supplier.id,
    customerId: customer.id,
    warehouseId: warehouse.id,
    ownedWarehouseId: ownedWarehouse.id,
    itemId: item.id,
    taxId,
    cashAccountId: cashAccount.id,
  };
}

async function createBranch(
  tenant: Awaited<ReturnType<typeof registerTenant>>,
  code: string,
  nameAr: string,
) {
  const now = new Date();
  const result = (await db.query(
    `INSERT INTO branches (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    [tenant.tenantId, tenant.companyId, code, nameAr, now, now],
  )) as { insertId: bigint };
  return String(result.insertId);
}

async function post(token: string, pathValue: string, branchId?: string) {
  const call = api().post(`/api/v1/${pathValue}/post`).set(auth(token));
  if (branchId) call.set('X-Branch-Id', branchId);
  return call.set(idem()).send({});
}

async function createReceipt(
  tenant: Awaited<ReturnType<typeof registerTenant>>,
  date: string,
  qty: string,
  agreedPrice?: string,
  branchId?: string,
) {
  const call = api().post('/api/v1/goods-notes').set(auth(tenant.token));
  if (branchId) call.set('X-Branch-Id', branchId);
  const draft = await expectStatus<{ id: string; lines: { agreedPrice: string | null }[] }>(
    await call.send({
      noteDate: date,
      noteType: 'CONSIGNMENT_IN',
      warehouseId: tenant.warehouseId,
      lines: [{ itemId: tenant.itemId, qty, ...(agreedPrice ? { agreedPrice } : {}) }],
    }),
    201,
    'create temporary receipt',
  );
  const detail = await expectStatus<{ journalEntryId: string | null }>(
    await post(tenant.token, `goods-notes/${draft.id}`, branchId),
    201,
    'post temporary receipt',
  );
  return { id: draft.id, agreedPrice: draft.lines[0]?.agreedPrice ?? null, journalEntryId: detail.journalEntryId };
}

async function createSale(
  tenant: Awaited<ReturnType<typeof registerTenant>>,
  date: string,
  qty: string,
  branchId?: string,
) {
  const call = api().post('/api/v1/sales-invoices').set(auth(tenant.token));
  if (branchId) call.set('X-Branch-Id', branchId);
  const draft = await expectStatus<{ id: string; lines: { id: string }[] }>(
    await call.send({
      invoiceDate: date,
      customerId: tenant.customerId,
      warehouseId: tenant.warehouseId,
      paymentType: 'CASH',
      cashAccountId: tenant.cashAccountId,
      lines: [{ itemId: tenant.itemId, qty, unitPrice: '35.000' }],
    }),
    201,
    'create sale',
  );
  const posted = await expectStatus<{ journalEntryId: string }>(
    await post(tenant.token, `sales-invoices/${draft.id}`, branchId),
    201,
    'post sale',
  );
  return { id: draft.id, lineId: draft.lines[0]!.id, journalEntryId: posted.journalEntryId };
}

async function openSales(token: string) {
  return expectStatus<{ items: { id: string; sourceId: string; openQty: string; agreedPrice: string | null }[] }>(
    await api().get('/api/v1/consignment/open-sales').set(auth(token)),
    200,
    'open sales',
  );
}

async function createSettlement(
  tenant: Awaited<ReturnType<typeof registerTenant>>,
  token: string,
  saleId: string,
  qty: string,
  unitPrice: string,
) {
  const draft = await expectStatus<{ id: string }>(
    await api().post('/api/v1/purchase-invoices').set(auth(token)).send({
      invoiceDate: '2025-02-20',
      supplierId: tenant.supplierId,
      warehouseId: tenant.warehouseId,
      paymentType: 'CREDIT',
      consignmentSettlement: true,
      lines: [{ consignmentSaleId: saleId, qty, unitPrice, taxCategoryId: tenant.taxId }],
    }),
    201,
    'create settlement',
  );
  return expectStatus<{ journalEntryId: string }>(
    await post(token, `purchase-invoices/${draft.id}`),
    201,
    'post settlement',
  );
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
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit').catch(() => undefined);
  }
  await db?.end();
}, 60_000);

describe('ADR-047 agreed supplier price and permissions', () => {
  it('keeps price reference-only, pre-fills by receipt date, enforces permissions, and isolates tenants', async () => {
    const a = await registerTenant(`CP-A-${RUN}`, `cp-a-${RUN}@test.dev`);
    const branchX = await createBranch(a, `CPX${RUN}`, 'فرع س');
    const branchY = await createBranch(a, `CPY${RUN}`, 'فرع ص');
    await createReceipt(a, '2025-01-01', '1', '7.000000', branchY);
    const branchMember = await addMember(BASE, a.token, {
      email: `cp-branch-${RUN}@test.dev`,
      roleCode: 'OWNER',
      password: PASS,
      defaultBranchId: branchX,
      branchIds: [branchX],
    });
    const branchSale = await createSale(a, '2025-01-02', '1', branchX);
    expect((await openSales(branchMember.token)).items.find((row) => row.sourceId === branchSale.id)?.agreedPrice).toBeNull();

    const receipt1 = await createReceipt(a, '2025-02-01', '10', '10.000000');
    expect(receipt1.journalEntryId).toBeNull();
    expect(new Decimal(receipt1.agreedPrice!).eq('10')).toBe(true);
    const saleD3 = await createSale(a, '2025-02-03', '3');
    const d3Row = (await openSales(a.token)).items.find((row) => row.sourceId === saleD3.id)!;
    expect(new Decimal(d3Row.agreedPrice!).eq('10.000')).toBe(true);
    expect(new Decimal(d3Row.openQty).eq('3')).toBe(true);
    const tempPool = (await db.query(
      `SELECT total_qty AS qty, total_value AS value
         FROM item_costs
        WHERE tenant_id = ? AND company_id = ? AND item_id = ? AND pool_warehouse_id = ?`,
      [a.tenantId, a.companyId, a.itemId, a.warehouseId],
    )) as { qty: string; value: string }[];
    expect(new Decimal(tempPool[0]!.qty).eq('7')).toBe(true);
    expect(new Decimal(tempPool[0]!.value).eq(0)).toBe(true);
    const movementsBeforeSettlement = (await db.query(
      'SELECT COUNT(*) AS n FROM stock_movements WHERE tenant_id = ? AND company_id = ?',
      [a.tenantId, a.companyId],
    )) as { n: number }[];
    const settlement1 = await createSettlement(a, a.token, d3Row.id, '3', '10.000');
    const lines1 = await api().get(`/api/v1/journal-entries/${settlement1.journalEntryId}`).set(auth(a.token));
    expect(lines1.status).toBe(200);
    const amounts1 = (lines1.body.lines as { debit: string; credit: string }[]);
    expect(amounts1.some((line) => new Decimal(line.debit).eq('30.000'))).toBe(true);
    expect(amounts1.some((line) => new Decimal(line.debit).eq('4.800'))).toBe(true);
    expect(amounts1.some((line) => new Decimal(line.credit).eq('34.800'))).toBe(true);
    expect((await db.query(
      'SELECT COUNT(*) AS n FROM stock_movements WHERE tenant_id = ? AND company_id = ?',
      [a.tenantId, a.companyId],
    ) as { n: number }[])[0]!.n).toBe(movementsBeforeSettlement[0]!.n);

    await createReceipt(a, '2025-02-05', '10', '12.000000');
    const saleD6 = await createSale(a, '2025-02-06', '3');
    const d6Row = (await openSales(a.token)).items.find((row) => row.sourceId === saleD6.id)!;
    expect(new Decimal(d6Row.agreedPrice!).eq('12.000')).toBe(true);
    const accountant = await addMember(BASE, a.token, {
      email: `cp-acct-${RUN}@test.dev`,
      roleCode: 'ACCOUNTANT',
      password: PASS,
    });
    const settlement2 = await createSettlement(a, accountant.token, d6Row.id, '3', '11.000');
    const lines2 = await api().get(`/api/v1/journal-entries/${settlement2.journalEntryId}`).set(auth(accountant.token));
    expect((lines2.body.lines as { debit: string; credit: string }[]).some((line) => new Decimal(line.debit).eq('33.000'))).toBe(true);
    expect((lines2.body.lines as { debit: string; credit: string }[]).some((line) => new Decimal(line.debit).eq('5.280'))).toBe(true);
    expect((lines2.body.lines as { debit: string; credit: string }[]).some((line) => new Decimal(line.credit).eq('38.280'))).toBe(true);

    const unpriced = await createReceipt(a, '2025-02-07', '2');
    expect(unpriced.agreedPrice).toBeNull();
    const invalidGrn = await api().post('/api/v1/goods-notes').set(auth(a.token)).send({
      noteDate: '2025-02-08',
      noteType: 'GRN',
      warehouseId: a.ownedWarehouseId,
      lines: [{ itemId: a.itemId, qty: '1', unitCost: '1.000', agreedPrice: '2.000' }],
    });
    expect(invalidGrn.status).toBe(400);
    expect(invalidGrn.body.error.code).toBe('VALIDATION');

    const storekeeper = await addMember(BASE, a.token, {
      email: `cp-store-${RUN}@test.dev`,
      roleCode: 'STOREKEEPER',
      password: PASS,
    });
    const storeReceipt = await api().post('/api/v1/goods-notes').set(auth(storekeeper.token)).send({
      noteDate: '2025-02-09',
      noteType: 'CONSIGNMENT_IN',
      warehouseId: a.warehouseId,
      lines: [{ itemId: a.itemId, qty: '1' }],
    });
    expect(storeReceipt.status).toBe(201);
    expect((await post(storekeeper.token, `goods-notes/${storeReceipt.body.id}`)).status).toBe(201);
    const refusedPrice = await api().post('/api/v1/goods-notes').set(auth(storekeeper.token)).send({
      noteDate: '2025-02-10',
      noteType: 'CONSIGNMENT_IN',
      warehouseId: a.warehouseId,
      lines: [{ itemId: a.itemId, qty: '1', agreedPrice: '9.000' }],
    });
    expect(refusedPrice.status).toBe(403);
    const pricedDraft = await api().post('/api/v1/goods-notes').set(auth(a.token)).send({
      noteDate: '2025-02-10',
      noteType: 'CONSIGNMENT_IN',
      warehouseId: a.warehouseId,
      lines: [{ itemId: a.itemId, qty: '1', agreedPrice: '15.000' }],
    });
    expect(pricedDraft.status).toBe(201);
    const hiddenDetail = await api().get(`/api/v1/goods-notes/${pricedDraft.body.id}`).set(auth(storekeeper.token));
    expect(hiddenDetail.body.lines[0].agreedPrice).toBeNull();
    const updateDraft = await api().put(`/api/v1/goods-notes/${pricedDraft.body.id}`).set(auth(storekeeper.token)).send({
      noteDate: '2025-02-10',
      noteType: 'CONSIGNMENT_IN',
      warehouseId: a.warehouseId,
      lines: [{ itemId: a.itemId, qty: '1' }],
    });
    expect(updateDraft.status).toBe(200);
    const persisted = (await db.query(
      'SELECT agreed_price AS price FROM goods_note_lines WHERE tenant_id = ? AND note_id = ?',
      [a.tenantId, pricedDraft.body.id],
    )) as { price: string }[];
    expect(new Decimal(persisted[0]!.price).eq('15')).toBe(true);

    const stockRole = await expectStatus<{ id: string }>(
      await api().post('/api/v1/roles/custom').set(auth(a.token)).send({
        code: `STOCK-${RUN.toUpperCase()}`,
        nameAr: 'مخزني',
        permissions: ['stock.movement'],
      }),
      201,
      'create stock-only role',
    );
    const stockMember = await addMember(BASE, a.token, {
      email: `cp-stock-${RUN}@test.dev`,
      roleCode: 'VIEWER',
      password: PASS,
    });
    await api().patch(`/api/v1/users/${stockMember.membershipId}`).set(auth(a.token)).send({ customRoleId: stockRole.id });
    const refusedReceipt = await api().post('/api/v1/goods-notes').set(auth(stockMember.token)).send({
      noteDate: '2025-02-11',
      noteType: 'CONSIGNMENT_IN',
      warehouseId: a.warehouseId,
      lines: [{ itemId: a.itemId, qty: '1' }],
    });
    expect(refusedReceipt.status).toBe(403);
    const allowedGrn = await api().post('/api/v1/goods-notes').set(auth(stockMember.token)).send({
      noteDate: '2025-02-11',
      noteType: 'GRN',
      warehouseId: a.ownedWarehouseId,
      lines: [{ itemId: a.itemId, qty: '1', unitCost: '2.000' }],
    });
    expect(allowedGrn.status).toBe(201);

    const pendingSale = await createSale(a, '2025-02-12', '1');
    const pendingRow = (await openSales(a.token)).items.find((row) => row.sourceId === pendingSale.id)!;
    const manageRole = await expectStatus<{ id: string }>(
      await api().post('/api/v1/roles/custom').set(auth(a.token)).send({
        code: `MANAGE-${RUN.toUpperCase()}`,
        nameAr: 'مشتريات',
        permissions: ['purchase.manage'],
      }),
      201,
      'create purchase-only role',
    );
    const manager = await addMember(BASE, a.token, {
      email: `cp-manage-${RUN}@test.dev`,
      roleCode: 'VIEWER',
      password: PASS,
    });
    await api().patch(`/api/v1/users/${manager.membershipId}`).set(auth(a.token)).send({ customRoleId: manageRole.id });
    expect((await api().get('/api/v1/consignment/open-sales').set(auth(manager.token))).status).toBe(403);
    const refusedSettlement = await api().post('/api/v1/purchase-invoices').set(auth(manager.token)).send({
      invoiceDate: '2025-02-20',
      supplierId: a.supplierId,
      warehouseId: a.warehouseId,
      paymentType: 'CREDIT',
      consignmentSettlement: true,
      lines: [{ consignmentSaleId: pendingRow.id, qty: '1', unitPrice: '10.000', taxCategoryId: a.taxId }],
    });
    expect(refusedSettlement.status).toBe(403);
    const settleRole = await expectStatus<{ id: string }>(
      await api().post('/api/v1/roles/custom').set(auth(a.token)).send({
        code: `SETTLE-${RUN.toUpperCase()}`,
        nameAr: 'تسوية',
        permissions: ['consignment.settle'],
      }),
      201,
      'create settle-only role',
    );
    const settlementUser = await addMember(BASE, a.token, {
      email: `cp-settle-${RUN}@test.dev`,
      roleCode: 'VIEWER',
      password: PASS,
    });
    await api().patch(`/api/v1/users/${settlementUser.membershipId}`).set(auth(a.token)).send({ customRoleId: settleRole.id });
    const redactedOpenSales = await openSales(settlementUser.token);
    expect(redactedOpenSales.items.find((row) => row.sourceId === pendingSale.id)?.agreedPrice).toBeNull();

    const b = await registerTenant(`CP-B-${RUN}`, `cp-b-${RUN}@test.dev`);
    const receiptB = await createReceipt(b, '2025-02-01', '2', '7.000000');
    const saleB = await createSale(b, '2025-02-03', '1');
    expect((await api().get(`/api/v1/goods-notes/${receipt1.id}`).set(auth(b.token))).status).toBe(404);
    expect(new Decimal((await openSales(b.token)).items.find((row) => row.sourceId === saleB.id)?.agreedPrice ?? '0').eq('7')).toBe(true);
    expect(
      new Decimal((await openSales(a.token)).items.find((row) => row.sourceId === pendingSale.id)?.agreedPrice ?? '0').eq('12'),
    ).toBe(true);
    expect(receiptB.journalEntryId).toBeNull();

    const trialBalance = await api().get('/api/v1/reports/trial-balance').set(auth(a.token));
    expect(trialBalance.status).toBe(200);
    expect(trialBalance.body.balanced).toBe(true);
    const stockVerification = await api().get('/api/v1/stock/verify').set(auth(a.token));
    expect(stockVerification.status).toBe(200);
    expect(stockVerification.body.mismatches).toEqual([]);
  }, 180_000);
});
