import 'dotenv/config';
import { bootApi, kit, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const PORT = 3907;
const RUN = Date.now().toString(36);

let boot: Booted | undefined;
let h: ReturnType<typeof kit>;

async function registerTenant(name: string) {
  const response = await h.api().post('/api/v1/auth/register').send({
    tenantName: `${name} ${RUN}`,
    ownerName: `Owner ${RUN}`,
    email: `price-lists-${name.toLowerCase()}-${RUN}@test.dev`,
    password: PASS,
  });
  expect(response.status).toBe(201);
  return response.body.accessToken as string;
}

beforeAll(async () => {
  boot = await bootApi(PORT);
  h = kit(boot.base, `price-lists-${RUN}`);
}, 60_000);

afterAll(async () => {
  await stopApi(boot);
  boot = undefined;
});

describe('sales price lists', () => {
  it('lazily creates system lists, validates custom lists, and resolves stored and computed prices', async () => {
    const token = await registerTenant('price-lists');
    const auth = h.auth(token);
    const initial = await h.api().get('/api/v1/price-lists').set(auth);
    expect(initial.status).toBe(200);
    const defaultLists = initial.body as { id: string; code: string; isSystem: boolean; isActive: boolean }[];
    const retail = defaultLists.find((row) => row.code === 'RETAIL')!;
    const wholesale = defaultLists.find((row) => row.code === 'WHOLESALE')!;
    expect(defaultLists.map((row) => row.code)).toEqual(['RETAIL', 'WHOLESALE']);
    expect(defaultLists.every((row) => row.isSystem && row.isActive)).toBe(true);

    const created = await h.api().post('/api/v1/price-lists').set(auth).send({
      code: ' promo_115 ',
      nameAr: 'ترويج',
      nameEn: 'Promotion',
    });
    expect([created.status, created.body.code]).toEqual([201, 'PROMO_115']);
    const duplicate = await h.api().post('/api/v1/price-lists').set(auth).send({
      code: 'PROMO_115',
      nameAr: 'Duplicate',
    });
    expect([duplicate.status, duplicate.body.error?.details?.field]).toEqual([409, 'code']);
    const reserved = await h.api().post('/api/v1/price-lists').set(auth).send({
      code: 'RETAIL',
      nameAr: 'Reserved',
    });
    expect([reserved.status, reserved.body.error?.details?.field]).toEqual([409, 'code']);
    const systemDeactivate = await h.api().put(`/api/v1/price-lists/${retail.id}`).set(auth).send({ isActive: false });
    expect(systemDeactivate.status).toBe(400);
    const deactivate = await h.api().put(`/api/v1/price-lists/${created.body.id}`).set(auth).send({ isActive: false });
    expect([deactivate.status, deactivate.body.isActive]).toEqual([200, false]);

    const unitsResponse = await h.api().get('/api/v1/units').set(auth);
    expect(unitsResponse.status).toBe(200);
    const units = unitsResponse.body as { id: string; code: string }[];
    const baseUnit = units[0]!;
    const boxResponse = await h.api().post('/api/v1/units').set(auth).send({
      code: `BOX-${RUN}`.slice(0, 50),
      nameAr: 'علبة',
      nameEn: 'Box',
    });
    expect(boxResponse.status).toBe(201);
    const itemResponse = await h.api().post('/api/v1/items').set(auth).send({
      code: `SUGAR-${RUN}`,
      nameAr: 'سكر',
      itemKind: 'STOCK',
      baseUnitId: baseUnit.id,
      salePrice: '1.250',
    });
    expect(itemResponse.status).toBe(201);
    const itemId = itemResponse.body.id as string;
    const setUnits = await h.api().put(`/api/v1/items/${itemId}/units`).set(auth).send({
      units: [{ unitId: boxResponse.body.id, factorToBase: '12' }],
    });
    expect(setUnits.status).toBe(200);
    const [boxItemUnit] = (await boot!.db.query(
      'SELECT id FROM item_units WHERE item_id = ? AND unit_id = ?',
      [itemId, boxResponse.body.id],
    )) as { id: bigint }[];
    const boxItemUnitId = boxItemUnit!.id.toString();
    expect(boxItemUnitId).not.toBe(boxResponse.body.id);

    expect((await h.api().put(`/api/v1/price-lists/${created.body.id}`).set(auth).send({ isActive: true })).status).toBe(200);
    const putPrices = await h.api().put(`/api/v1/items/${itemId}/prices`).set(auth).send({
      prices: [
        { priceListId: wholesale.id, unitId: baseUnit.id, price: '1.000' },
        { priceListId: created.body.id, unitId: baseUnit.id, price: '1.150' },
      ],
    });
    expect(putPrices.status).toBe(200);
    const wholesaleResolved = await h.api()
      .get(`/api/v1/price-lists/${wholesale.id}/item-prices?itemIds=${itemId}`)
      .set(auth);
    expect(wholesaleResolved.status).toBe(200);
    const wholesaleItem = (wholesaleResolved.body as {
      itemId: string;
      units: { unitId: string; itemUnitId: string | null; price: string | null; source: string | null }[];
    }[])
      .find((row) => row.itemId === itemId)!;
    expect(wholesaleItem.units.find((unit) => unit.unitId === baseUnit.id)).toMatchObject({
      itemUnitId: null,
      price: '1',
      source: 'LIST',
    });
    expect(wholesaleItem.units.find((unit) => unit.unitId === boxResponse.body.id)).toMatchObject({
      itemUnitId: boxItemUnitId,
      price: '12',
      source: 'COMPUTED',
    });

    const withOverride = await h.api().put(`/api/v1/items/${itemId}/prices`).set(auth).send({
      prices: [
        { priceListId: wholesale.id, unitId: baseUnit.id, price: '1.000' },
        { priceListId: wholesale.id, unitId: boxResponse.body.id, price: '11.500' },
        { priceListId: created.body.id, unitId: baseUnit.id, price: '1.150' },
      ],
    });
    expect(withOverride.status).toBe(200);
    const overrideResolved = await h.api()
      .get(`/api/v1/price-lists/${wholesale.id}/item-prices?itemIds=${itemId}`)
      .set(auth);
    const overrideItem = (overrideResolved.body as {
      itemId: string;
      units: { unitId: string; itemUnitId: string | null; price: string | null; source: string | null }[];
    }[])
      .find((row) => row.itemId === itemId)!;
    expect(overrideItem.units.find((unit) => unit.unitId === boxResponse.body.id)).toMatchObject({
      itemUnitId: boxItemUnitId,
      price: '11.5',
      source: 'LIST',
    });

    const retailBaseRow = await h.api().put(`/api/v1/items/${itemId}/prices`).set(auth).send({
      prices: [{ priceListId: retail.id, unitId: baseUnit.id, price: '1.250' }],
    });
    expect(retailBaseRow.status).toBe(400);
    const report = await h.api().get(`/api/v1/reports/price-lists?priceListIds=${wholesale.id}&includeUnits=true`).set(auth);
    expect(report.status).toBe(200);
    const invalidPriceListFilter = await h.api()
      .get(`/api/v1/reports/price-lists?priceListIds=${wholesale.id},0`)
      .set(auth);
    expect(invalidPriceListFilter.status).toBe(400);
    const invalidItemGroupFilter = await h.api()
      .get('/api/v1/reports/price-lists?itemGroupId=not-an-id')
      .set(auth);
    expect(invalidItemGroupFilter.status).toBe(400);
    expect(report.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId, prices: expect.arrayContaining([expect.objectContaining({ priceListId: wholesale.id, price: '1' })]) }),
    ]));
    const reportItems = report.body.items as { itemId: string; units: unknown[] }[];
    expect(reportItems.find((row) => row.itemId === itemId)?.units).toHaveLength(1);
  }, 60_000);
});
