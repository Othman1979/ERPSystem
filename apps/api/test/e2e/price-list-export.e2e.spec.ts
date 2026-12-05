import 'dotenv/config';
import ExcelJS from 'exceljs';
import { bootApi, kit, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const PORT = 3910;
const RUN = Date.now().toString(36);

let boot: Booted | undefined;
let h: ReturnType<typeof kit>;

beforeAll(async () => {
  boot = await bootApi(PORT);
  h = kit(boot.base, `price-list-export-${RUN}`);
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
  boot = undefined;
});

it('exports all matching items beyond the interactive page size', async () => {
  const registration = await h.api().post('/api/v1/auth/register').send({
    tenantName: `Price list export ${RUN}`,
    ownerName: `Owner ${RUN}`,
    email: `price-list-export-${RUN}@test.dev`,
    password: PASS,
  });
  expect(registration.status).toBe(201);
  const token = registration.body.accessToken as string;
  const auth = h.auth(token);
  const units = (await h.api().get('/api/v1/units').set(auth)).body as { id: string; code: string }[];
  const baseUnitId = units.find((unit) => unit.code === 'PCS')!.id;
  const itemCodes: string[] = [];
  for (let index = 0; index < 22; index += 1) {
    const code = `RPT-${RUN}-${index.toString().padStart(2, '0')}`;
    const created = await h.api().post('/api/v1/items').set(auth).send({
      code,
      nameAr: `صنف ${index}`,
      itemKind: 'STOCK',
      baseUnitId,
    });
    expect(created.status).toBe(201);
    itemCodes.push(code);
  }

  const exported = await h.api()
    .get('/api/v1/reports/price-lists?format=xlsx&pageSize=20')
    .set(auth)
    .buffer(true)
    .parse((response, callback) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  expect(exported.status).toBe(200);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(exported.body as unknown as ArrayBuffer);
  const values = workbook.worksheets[0]!.getSheetValues();
  expect(values.length).toBeGreaterThan(20);
  const contents = JSON.stringify(values);
  for (const code of itemCodes) expect(contents).toContain(code);
});
