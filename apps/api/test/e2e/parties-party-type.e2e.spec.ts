/**
 * Customer and supplier party selections include BOTH parties without crossing tenants.
 * Real MariaDB (erp_test), built API on :3894. Run `pnpm build` before `pnpm test`.
 */
import 'dotenv/config';
import request from 'supertest';
import { bootApi, stopApi, kit, PASS, type Booted } from './support/sales-order-kit.js';

const PORT = 3894;
const RUN = Date.now().toString(36);

let boot: Booted | undefined;
let h: ReturnType<typeof kit>;

async function registerTenant(name: string, suffix: string): Promise<string> {
  const response = await request(boot!.base)
    .post('/api/v1/auth/register')
    .send({
      tenantName: `${name} ${RUN}`,
      ownerName: `Owner ${suffix}`,
      email: `parties-type-${suffix}-${RUN}@test.dev`,
      password: PASS,
    });
  expect(response.status).toBe(201);
  return (response.body as { accessToken: string }).accessToken;
}

async function createParty(
  token: string,
  code: string,
  partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
): Promise<string> {
  const response = await h
    .api()
    .post('/api/v1/parties')
    .set(h.auth(token))
    .send({ code, nameAr: code, partyType });
  expect(response.status).toBe(201);
  return (response.body as { id: string }).id;
}

async function listParties(token: string, partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH') {
  const response = await h.api().get('/api/v1/parties').query({ partyType }).set(h.auth(token));
  expect(response.status).toBe(200);
  return (response.body as { items: { id: string }[] }).items.map((party) => party.id);
}

beforeAll(async () => {
  boot = await bootApi(PORT);
  h = kit(boot.base, `party-type-${RUN}`);
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
  boot = undefined;
});

describe('party type list selection', () => {
  it('includes BOTH for customer and supplier lists, keeps BOTH exact, and isolates tenants', async () => {
    const tenantA = await registerTenant('Party Types A', 'a');
    const tenantB = await registerTenant('Party Types B', 'b');
    const customerA = await createParty(tenantA, `C-${RUN}`, 'CUSTOMER');
    const supplierA = await createParty(tenantA, `S-${RUN}`, 'SUPPLIER');
    const bothA = await createParty(tenantA, `B-${RUN}`, 'BOTH');
    const bothB = await createParty(tenantB, `B-${RUN}`, 'BOTH');

    const customers = await listParties(tenantA, 'CUSTOMER');
    const suppliers = await listParties(tenantA, 'SUPPLIER');
    const bothParties = await listParties(tenantA, 'BOTH');

    expect(customers).toEqual(expect.arrayContaining([customerA, bothA]));
    expect(customers).toHaveLength(2);
    expect(suppliers).toEqual(expect.arrayContaining([supplierA, bothA]));
    expect(suppliers).toHaveLength(2);
    expect(bothParties).toEqual([bothA]);
    for (const ids of [customers, suppliers, bothParties]) {
      expect(ids).not.toContain(bothB);
    }
  }, 60_000);
});
