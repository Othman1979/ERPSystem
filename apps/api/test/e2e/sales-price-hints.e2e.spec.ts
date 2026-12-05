import 'dotenv/config';
import { bootApi, kit, PASS, stopApi, type Booted } from './support/sales-order-kit.js';
import { addMember } from './support/members.js';

const PORT = 3908;
const RUN = Date.now().toString(36);

let boot: Booted | undefined;
let h: ReturnType<typeof kit>;

beforeAll(async () => {
  boot = await bootApi(PORT);
  h = kit(boot.base, `sales-price-hints-${RUN}`);
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
  boot = undefined;
});

describe('sales price hints', () => {
  it('uses POSTED sales only, converts requested units, scopes customer and branch history, and isolates tenants', async () => {
    const register = async (suffix: string) => {
      const name = `Sales hints ${suffix} ${RUN}`;
      const response = await h.api().post('/api/v1/auth/register').send({
        tenantName: name,
        ownerName: `Owner ${suffix}`,
        email: `sales-hints-${suffix}-${RUN}@test.dev`,
        password: PASS,
      });
      expect(response.status).toBe(201);
      const [tenant] = (await boot!.db.query('SELECT id FROM tenants WHERE name = ?', [name])) as { id: bigint }[];
      const [company] = (await boot!.db.query(
        'SELECT id FROM companies WHERE tenant_id = ? ORDER BY id LIMIT 1',
        [tenant!.id],
      )) as { id: bigint }[];
      return { token: response.body.accessToken as string, tenantId: tenant!.id, companyId: company!.id };
    };
    const a = await register('A');
    const b = await register('B');
    const auth = h.auth(a.token);
    const units = (await h.api().get('/api/v1/units').set(auth)).body as { id: string; code: string }[];
    const baseUnitId = units.find((unit) => unit.code === 'PCS')!.id;
    const pack = await h.api().post('/api/v1/units').set(auth).send({
      code: `PACK-${RUN}`,
      nameAr: 'حزمة',
      nameEn: 'Pack',
    });
    expect(pack.status).toBe(201);
    const party = await h.api().post('/api/v1/parties').set(auth).send({
      code: `BOTH-${RUN}`,
      nameAr: 'عميل ومورد',
      nameEn: 'Customer and supplier',
      partyType: 'BOTH',
    });
    expect(party.status).toBe(201);
    const warehouse = await h.api().post('/api/v1/warehouses').set(auth).send({
      code: `HINT-W-${RUN}`,
      nameAr: 'مستودع',
    });
    expect(warehouse.status).toBe(201);
    const item = await h.api().post('/api/v1/items').set(auth).send({
      code: `HINT-I-${RUN}`,
      nameAr: 'صنف',
      baseUnitId,
    });
    expect(item.status).toBe(201);
    const itemId = String(item.body.id);
    expect((await h.api().put(`/api/v1/items/${itemId}/units`).set(auth).send({
      units: [{ unitId: pack.body.id, factorToBase: '6' }],
    })).status).toBe(200);
    const itemUnits = (await boot!.db.query(
      'SELECT id, unit_id AS unitId FROM item_units WHERE tenant_id = ? AND item_id = ?',
      [a.tenantId, itemId],
    )) as { id: bigint; unitId: bigint }[];
    const packItemUnitId = itemUnits.find((unit) => unit.unitId.toString() === String(pack.body.id))!.id;
    const branches = (await boot!.db.query(
      'SELECT id, code FROM branches WHERE tenant_id = ? AND company_id = ? ORDER BY id',
      [a.tenantId, a.companyId],
    )) as { id: bigint; code: string }[];
    const main = branches.find((branch) => branch.code === 'MAIN') ?? branches[0]!;
    const now = new Date();
    await boot!.db.query(
      `INSERT INTO branches (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [a.tenantId, a.companyId, `HINT-B2-${RUN}`, 'فرع آخر', now, now],
    );
    const [otherBranch] = (await boot!.db.query(
      'SELECT id FROM branches WHERE tenant_id = ? AND company_id = ? AND code = ?',
      [a.tenantId, a.companyId, `HINT-B2-${RUN}`],
    )) as { id: bigint }[];

    const insertSale = async (date: string, status: 'DRAFT' | 'POSTED', branchId: bigint, net: string, invoiceNo: string) => {
      const result = await boot!.db.query(
        `INSERT INTO sales_invoices
          (tenant_id, company_id, branch_id, invoice_no, invoice_date, customer_id, warehouse_id, payment_type,
           status, net_total, tax_total, grand_total, paid_amount, posted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'CREDIT', ?, ?, 0, ?, 0, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
        [a.tenantId, a.companyId, branchId, invoiceNo, date, party.body.id, warehouse.body.id, status, net, net, status === 'POSTED' ? new Date() : null],
      ) as { insertId: bigint };
      await boot!.db.query(
        `INSERT INTO sales_invoice_lines
          (tenant_id, invoice_id, line_no, item_id, item_unit_id, qty, qty_base, unit_price, net_amount,
           tax_rate, tax_amount, line_total, created_at)
         VALUES (?, ?, 1, ?, ?, 1, 6, ?, ?, 16, ?, ?, CURRENT_TIMESTAMP(3))`,
        [a.tenantId, result.insertId, itemId, packItemUnitId, net, net, '0.000', net],
      );
    };
    await insertSale('2026-01-10', 'POSTED', main.id, '18.000', `HINT-MAIN-${RUN}`);
    await insertSale('2026-02-10', 'POSTED', otherBranch!.id, '60.000', `HINT-OTHER-${RUN}`);
    await insertSale('2026-03-10', 'DRAFT', main.id, '600.000', `HINT-DRAFT-${RUN}`);

    const priceHints = (token: string, customerId?: string) => h.api().post('/api/v1/sales/price-hints')
      .set(h.auth(token))
      .send({ lines: [{ itemId }, { itemId, itemUnitId: packItemUnitId.toString() }], ...(customerId ? { customerId } : {}) });
    const all = await priceHints(a.token, String(party.body.id));
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ lines: [
        {
          lastSale: {
            unitPrice: '10',
            invoiceNo: `HINT-OTHER-${RUN}`,
            customer: { nameEn: 'Customer and supplier' },
          },
          lastSaleToCustomer: { unitPrice: '10' },
        },
        { lastSale: { unitPrice: '60', invoiceNo: `HINT-OTHER-${RUN}` }, lastSaleToCustomer: { unitPrice: '60' } },
      ] });
    const withoutCustomer = await priceHints(a.token);
    expect(withoutCustomer.body.lines[0]).toMatchObject({
      lastSale: { invoiceNo: `HINT-OTHER-${RUN}`, unitPrice: '10' },
      lastSaleToCustomer: null,
    });
    expect((await h.api().post('/api/v1/sales/price-hints').set(auth).send({ lines: [] })).status).toBe(400);
    const member = await addMember(boot!.base, a.token, {
      email: `sales-hints-branch-${RUN}@test.dev`,
      roleCode: 'ACCOUNTANT',
      password: PASS,
      branchIds: [main.id.toString()],
      defaultBranchId: main.id.toString(),
      tenantId: a.tenantId.toString(),
    });
    const branchOnly = await priceHints(member.token, String(party.body.id));
    expect(branchOnly.status).toBe(200);
    expect(branchOnly.body.lines[0]).toMatchObject({
      lastSale: { unitPrice: '3', invoiceNo: `HINT-MAIN-${RUN}` },
      lastSaleToCustomer: { unitPrice: '3', invoiceNo: `HINT-MAIN-${RUN}` },
    });
    const foreign = await priceHints(b.token);
    expect(foreign.status).toBe(400);
  }, 60_000);
});
