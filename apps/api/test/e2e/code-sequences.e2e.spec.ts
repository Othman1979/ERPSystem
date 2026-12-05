import 'dotenv/config';
import request from 'supertest';
import { bootApi, stopApi, kit, PASS, type Booted } from './support/sales-order-kit.js';

const PORT = 3896;
const RUN = Date.now().toString(36);

let boot: Booted | undefined;
let h: ReturnType<typeof kit>;

async function registerTenant(name: string, suffix: string) {
  const email = `code-sequences-${suffix}-${RUN}@test.dev`;
  const response = await request(boot!.base).post('/api/v1/auth/register').send({
    tenantName: `${name} ${RUN}`,
    ownerName: `Owner ${suffix}`,
    email,
    password: PASS,
  });
  if (response.status !== 201) throw new Error(`register tenant → ${response.status} ${JSON.stringify(response.body)}`);
  return { token: (response.body as { accessToken: string }).accessToken, email };
}

async function createParty(
  token: string,
  partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
  code?: string,
  companyId?: string,
) {
  const request = h.api().post('/api/v1/parties').set(h.auth(token));
  if (companyId) request.set('X-Company-Id', companyId);
  const response = await request.send({
    ...(code !== undefined ? { code } : {}),
    nameAr: `Party ${partyType} ${RUN}`,
    partyType,
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; code: string };
}

beforeAll(async () => {
  boot = await bootApi(PORT);
  h = kit(boot.base, `code-sequences-${RUN}`);
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
  boot = undefined;
});

describe('company-scoped master-data code sequences', () => {
  it('returns all defaults, allocates after numeric suffixes, skips manual collisions, and serializes parallel creates', async () => {
    const tenant = await registerTenant('Code sequences', 'a');
    const defaults = await h.api().get('/api/v1/code-sequences').set(h.auth(tenant.token));
    expect(defaults.status).toBe(200);
    expect(defaults.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: 'CUSTOMER', prefix: 'CUS-', nextNumber: 1, padding: 3, preview: 'CUS-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'SUPPLIER', prefix: 'SUP-', nextNumber: 1, padding: 3, preview: 'SUP-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'ITEM', prefix: 'ITEM-', nextNumber: 1, padding: 3, preview: 'ITEM-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'WAREHOUSE', prefix: 'WH-', nextNumber: 1, padding: 3, preview: 'WH-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'EMPLOYEE', prefix: 'EMP-', nextNumber: 1, padding: 3, preview: 'EMP-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'COST_CENTER', prefix: 'CC-', nextNumber: 1, padding: 3, preview: 'CC-001', highestUsed: 0 }),
      expect.objectContaining({ entityType: 'CASH_BOX', prefix: 'CB-', nextNumber: 1, padding: 3, preview: 'CB-001', highestUsed: 0 }),
    ]));
    expect(defaults.body).toHaveLength(7);

    await createParty(tenant.token, 'SUPPLIER', 'SUP-007');
    expect((await createParty(tenant.token, 'SUPPLIER')).code).toBe('SUP-008');
    await createParty(tenant.token, 'SUPPLIER', 'SUP-100');
    const paddingOnly = await h.api().put('/api/v1/code-sequences/SUPPLIER')
      .set(h.auth(tenant.token))
      .send({ padding: 4 });
    expect(paddingOnly.status).toBe(200);
    expect(paddingOnly.body).toMatchObject({ prefix: 'SUP-', nextNumber: 9, padding: 4, highestUsed: 100 });

    const configured = await h.api().put('/api/v1/code-sequences/CUSTOMER')
      .set(h.auth(tenant.token))
      .send({ prefix: 'CUS-', nextNumber: 1, padding: 3 });
    expect(configured.status).toBe(200);
    await createParty(tenant.token, 'CUSTOMER', 'CUS-001');
    expect((await createParty(tenant.token, 'CUSTOMER')).code).toBe('CUS-002');
    expect((await createParty(tenant.token, 'BOTH')).code).toBe('CUS-003');

    const parallel = await Promise.all([
      createParty(tenant.token, 'CUSTOMER'),
      createParty(tenant.token, 'CUSTOMER'),
    ]);
    expect(parallel.map((party) => party.code).sort()).toEqual(['CUS-004', 'CUS-005']);

    await createParty(tenant.token, 'CUSTOMER', 'CUS-100');
    const preview = await h.api().get('/api/v1/code-sequences').set(h.auth(tenant.token));
    const customerSequence = preview.body.find((row: { entityType: string }) => row.entityType === 'CUSTOMER') as {
      preview: string;
    };
    expect(customerSequence.preview).toBe('CUS-006');
    expect((await createParty(tenant.token, 'CUSTOMER')).code).toBe(customerSequence.preview);
  }, 60_000);

  it('advances nextNumber when a prefix-only update follows a higher manual code', async () => {
    const tenant = await registerTenant('Prefix-only sequence update', 'e');
    await createParty(tenant.token, 'CUSTOMER', 'NEW-005');

    const updated = await h.api().put('/api/v1/code-sequences/CUSTOMER')
      .set(h.auth(tenant.token))
      .send({ prefix: 'NEW-' });
    expect([updated.status, updated.body.nextNumber]).toEqual([200, 6]);

    expect((await createParty(tenant.token, 'CUSTOMER')).code).toBe('NEW-006');
  }, 60_000);

  it('guards settings updates, audits changes, and isolates sequence settings by tenant', async () => {
    const tenantA = await registerTenant('Code settings A', 'b');
    const tenantB = await registerTenant('Code settings B', 'c');
    await createParty(tenantA.token, 'CUSTOMER', 'CUS-010');

    const emptyCodeUpdate = await h.api().put('/api/v1/code-sequences/CUSTOMER')
      .set(h.auth(tenantA.token))
      .send({});
    expect(emptyCodeUpdate.status).toBe(400);

    const conflict = await h.api().put('/api/v1/code-sequences/CUSTOMER')
      .set(h.auth(tenantA.token))
      .send({ prefix: 'CUS-', nextNumber: 10, padding: 3 });
    expect([conflict.status, conflict.body.error?.code, conflict.body.error?.details?.field]).toEqual([
      409,
      'CONFLICT',
      'nextNumber',
    ]);

    const updated = await h.api().put('/api/v1/code-sequences/CUSTOMER')
      .set(h.auth(tenantA.token))
      .send({ prefix: 'CLIENT-', nextNumber: 20, padding: 4 });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ prefix: 'CLIENT-', nextNumber: 20, padding: 4, preview: 'CLIENT-0020' });

    const tenantBSettings = await h.api().get('/api/v1/code-sequences').set(h.auth(tenantB.token));
    expect(tenantBSettings.status).toBe(200);
    expect(tenantBSettings.body.find((row: { entityType: string }) => row.entityType === 'CUSTOMER'))
      .toMatchObject({ prefix: 'CUS-', nextNumber: 1 });

    const tenantUsers = await boot!.db.query(
      'SELECT tm.tenant_id FROM tenant_memberships tm JOIN users u ON u.id = tm.user_id WHERE u.email = ?',
      [tenantA.email],
    ) as { tenant_id: string }[];
    const tenantId = tenantUsers[0]?.tenant_id;
    expect(tenantId).toBeDefined();
    const audits = await boot!.db.query(
      "SELECT before_json, after_json FROM audit_logs WHERE tenant_id = ? AND action = 'code_sequence.update'",
      [tenantId],
    ) as { before_json: string; after_json: string }[];
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits.some((row) => JSON.stringify(row.after_json).includes('CLIENT-'))).toBe(true);

    const fiscalYear = await h.api().post('/api/v1/fiscal-years').set(h.auth(tenantA.token)).send({
      code: `FY-${RUN}`,
      startDate: '2050-01-01',
      endDate: '2050-12-31',
    });
    expect(fiscalYear.status).toBe(201);
    const sequences = await h.api().get(`/api/v1/document-sequences?fiscalYearId=${fiscalYear.body.id}`)
      .set(h.auth(tenantA.token));
    expect(sequences.status).toBe(200);
    const sequence = sequences.body[0] as { id: string; prefix: string; nextNumber: number; padding: number };
    const emptyDocumentUpdate = await h.api().put(`/api/v1/document-sequences/${sequence.id}`)
      .set(h.auth(tenantA.token))
      .send({});
    expect(emptyDocumentUpdate.status).toBe(400);
    const foreignUpdate = await h.api().put(`/api/v1/document-sequences/${sequence.id}`)
      .set(h.auth(tenantB.token))
      .send({ prefix: sequence.prefix, nextNumber: sequence.nextNumber + 1, padding: sequence.padding });
    expect(foreignUpdate.status).toBe(404);
    const raised = await h.api().put(`/api/v1/document-sequences/${sequence.id}`)
      .set(h.auth(tenantA.token))
      .send({ prefix: sequence.prefix, nextNumber: sequence.nextNumber + 5, padding: sequence.padding });
    expect(raised.status).toBe(200);
    const lowered = await h.api().put(`/api/v1/document-sequences/${sequence.id}`)
      .set(h.auth(tenantA.token))
      .send({ prefix: sequence.prefix, nextNumber: sequence.nextNumber, padding: sequence.padding });
    expect([lowered.status, lowered.body.error?.code, lowered.body.error?.details?.field]).toEqual([
      409,
      'CONFLICT',
      'nextNumber',
    ]);

    const nextYear = await h.api().post('/api/v1/fiscal-years').set(h.auth(tenantA.token)).send({
      code: `FY2-${RUN}`,
      startDate: '2051-01-01',
      endDate: '2051-12-31',
    });
    expect(nextYear.status).toBe(201);
    const nextYearSequences = await h.api().get(`/api/v1/document-sequences?fiscalYearId=${nextYear.body.id}`)
      .set(h.auth(tenantA.token));
    expect(nextYearSequences.status).toBe(200);
    const firstYearSales = (sequences.body as Array<{
      id: string;
      documentType: string;
      prefix: string;
      nextNumber: number;
      padding: number;
    }>).find((row) => row.documentType === 'SALES_INVOICE')!;
    const nextYearSales = (nextYearSequences.body as Array<{
      id: string;
      documentType: string;
      prefix: string;
      nextNumber: number;
      padding: number;
    }>).find((row) => row.documentType === 'SALES_INVOICE')!;
    const firstYearClosing = (sequences.body as Array<{
      id: string;
      documentType: string;
      prefix: string;
    }>).find((row) => row.documentType === 'YEAR_CLOSING')!;
    const changedClosingPrefix = await h.api().put(`/api/v1/document-sequences/${firstYearClosing.id}`)
      .set(h.auth(tenantA.token))
      .send({ prefix: 'CL-EDIT' });
    expect(changedClosingPrefix.status).toBe(200);
    const restoredClosingPrefix = await h.api().put(`/api/v1/document-sequences/${firstYearClosing.id}`)
      .set(h.auth(tenantA.token))
      .send({ prefix: 'CL' });
    expect([restoredClosingPrefix.status, restoredClosingPrefix.body.prefix]).toEqual([200, 'CL']);
    const duplicatePrefix = await h.api().put(`/api/v1/document-sequences/${nextYearSales.id}`)
      .set(h.auth(tenantA.token))
      .send({
        prefix: firstYearSales.prefix,
        nextNumber: nextYearSales.nextNumber,
        padding: nextYearSales.padding,
      });
    expect([duplicatePrefix.status, duplicatePrefix.body.error?.code, duplicatePrefix.body.error?.details?.field]).toEqual([
      409,
      'CONFLICT',
      'prefix',
    ]);
  }, 60_000);

  it('maintains independent sequence counters for companies in one tenant', async () => {
    const tenant = await registerTenant('Company sequences', 'd');
    expect((await createParty(tenant.token, 'CUSTOMER')).code).toBe('CUS-001');

    const createdCompany = await h.api().post('/api/v1/companies')
      .set(h.auth(tenant.token))
      .send({ legalNameAr: `Second company ${RUN}` });
    expect(createdCompany.status).toBe(201);
    const secondCompanyId = createdCompany.body.id as string;

    expect((await createParty(tenant.token, 'CUSTOMER', undefined, secondCompanyId)).code).toBe('CUS-001');
    expect((await createParty(tenant.token, 'CUSTOMER', undefined, secondCompanyId)).code).toBe('CUS-002');
    expect((await createParty(tenant.token, 'CUSTOMER')).code).toBe('CUS-002');
  }, 60_000);
});
