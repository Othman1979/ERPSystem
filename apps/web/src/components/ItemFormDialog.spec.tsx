// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemListItemDto } from '@erp/api-client';
import i18n from '../i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;
window.requestAnimationFrame ??= (callback) => window.setTimeout(() => callback(Date.now()), 0);
window.cancelAnimationFrame ??= (handle) => window.clearTimeout(handle);

const ok = <T,>(data: T) => Promise.resolve({ data, status: 200, headers: new Headers() });
const api = vi.hoisted(() => ({ update: vi.fn(), create: vi.fn(), fetch: vi.fn() }));
const auth = vi.hoisted(() => ({ canManagePrices: true }));
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  catalogControllerUpdateItem: (...args: unknown[]) => api.update(...args),
  catalogControllerCreateItem: (...args: unknown[]) => api.create(...args),
  apiFetchData: (...args: unknown[]) => api.fetch(...args),
  catalogControllerListGroups: () => ok([]),
  settingsControllerListTaxCategories: () => ok([]),
  settingsControllerListUnits: () => ok([
    { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces' },
    { id: 'unit-box', code: 'BOX', nameAr: 'Box' },
  ]),
  warehousesControllerList: () => ok([]),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    can: (permission: string) => permission !== 'price.manage' || auth.canManagePrices,
    hasModule: () => true,
  }),
}));

const { ItemFormDialog } = await import('./ItemFormDialog');
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  api.fetch.mockImplementation((path: string) =>
    Promise.resolve(
      path.includes('/prices')
        ? { baseUnitId: 'unit-pcs', salePrice: null, lists: [], units: [], items: [], resolved: [] }
        : [{ id: 'retail', code: 'RETAIL', nameAr: 'التجزئة', nameEn: 'Retail', isActive: true, isSystem: true }],
    ),
  );
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
  auth.canManagePrices = true;
});

const renderDialog = async (
  excludeKinds?: ('STOCK' | 'MANUFACTURED' | 'RECIPE' | 'SERVICE')[],
  editing?: ItemListItemDto,
  initialValues?: { baseUnitId: string },
  onSaved: () => void = () => undefined,
) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AntApp>
          <ItemFormDialog
            open
            editing={editing}
            initialValues={initialValues}
            excludeKinds={excludeKinds}
            onSaved={onSaved}
            onCancel={() => undefined}
          />
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
};

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function chooseSelectOption(selector: Element, label: string) {
  act(() => selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const option = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find((row) =>
    row.textContent?.includes(label),
  );
  expect(option).toBeDefined();
  act(() => option!.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('ItemFormDialog kind exclusions', () => {
  it('omits excluded kinds from the selector', async () => {
    await renderDialog(['RECIPE']);
    const dialog = document.querySelector('.ant-modal')!;
    expect(dialog.textContent).toContain(i18n.t('items.stock'));
    expect(dialog.textContent).toContain(i18n.t('items.manufactured'));
    expect(dialog.textContent).not.toContain(i18n.t('items.recipe'));
  });

  it('keeps every kind when no exclusions are supplied', async () => {
    await renderDialog();
    expect(document.querySelector('.ant-modal')?.textContent).toContain(i18n.t('items.recipe'));
  });

  it('disables sale price editing without price.manage', async () => {
    auth.canManagePrices = false;
    await renderDialog(undefined, undefined, { baseUnitId: 'unit-pcs' });
    const modal = document.querySelector('.ant-modal')!;
    const retailRow = [...modal.querySelectorAll('tr')].find((row) =>
      row.textContent?.includes('RETAIL'),
    );
    const priceInput = retailRow?.querySelector<HTMLInputElement>('input[role="spinbutton"]');
    expect(priceInput).toBeDefined();
    expect(priceInput?.disabled).toBe(true);
  });

  it('clears price rows after Save & new', async () => {
    const lists = [
      { id: 'retail', code: 'RETAIL', nameAr: 'التجزئة', nameEn: 'Retail', isActive: true, isSystem: true },
      { id: 'wholesale', code: 'WHOLESALE', nameAr: 'الجملة', nameEn: 'Wholesale', isActive: true, isSystem: true },
    ];
    api.fetch.mockImplementation((path: string) =>
      Promise.resolve(path.includes('/prices')
        ? { baseUnitId: 'unit-pcs', salePrice: null, lists, units: [], items: [], resolved: [] }
        : lists),
    );
    api.create.mockReset().mockResolvedValue(ok({
      id: 'created-1',
      code: 'AUTO-1',
      nameAr: 'First item',
      nameEn: null,
      itemKind: 'STOCK',
      salePrice: null,
      taxCategoryId: null,
      baseUnitId: 'unit-pcs',
    } as never));
    await renderDialog(undefined, undefined, { baseUnitId: 'unit-pcs' });

    const wholesaleRow = [...document.querySelectorAll('tr')].find((row) => row.textContent?.includes('WHOLESALE'));
    const wholesaleInput = wholesaleRow?.querySelector<HTMLInputElement>('input');
    expect(wholesaleInput).toBeDefined();
    setInputValue(wholesaleInput!, '3.500');
    const nameInput = [...document.querySelectorAll('.ant-form-item')].find((row) =>
      row.textContent?.includes(i18n.t('items.nameAr')),
    )?.querySelector<HTMLInputElement>('input');
    setInputValue(nameInput!, 'First item');
    const saveAndNew = [...document.querySelectorAll<HTMLButtonElement>('.form-dialog-footer button')].find((button) =>
      button.textContent?.includes(i18n.t('common.saveAndNew')),
    );
    await act(async () => saveAndNew?.click());
    for (let attempt = 0; attempt < 50 && !api.create.mock.calls.length; attempt++) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }

    const baseUnit = [...document.querySelectorAll('.ant-form-item')].find((row) =>
      row.textContent?.includes(i18n.t('items.baseUnit')),
    )?.querySelector('.ant-select-selector');
    await chooseSelectOption(baseUnit!, 'PCS');
    const resetWholesaleRow = [...document.querySelectorAll('tr')].find((row) => row.textContent?.includes('WHOLESALE'));
    expect(resetWholesaleRow?.querySelector<HTMLInputElement>('input')?.value).not.toBe('3.5');
    expect(resetWholesaleRow?.querySelector<HTMLInputElement>('input')?.value).not.toBe('3.500');
  });

  it('keeps the Retail base price editable after changing the base unit', async () => {
    const item = {
      id: 'item-1',
      code: 'ITEM-1',
      nameAr: 'Item one',
      nameEn: null,
      description: null,
      itemGroupId: null,
      itemKind: 'STOCK',
      baseUnitId: 'unit-pcs',
      taxCategoryId: null,
      salePrice: '4.250',
      purchasePrice: null,
      minStock: '0',
      maxStock: null,
      defaultWarehouseId: null,
      salePriceIncludesTax: false,
      imageUrl: null,
      isActive: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      createdBy: null,
      updatedBy: null,
      baseUnit: { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces' },
      itemGroup: null,
      taxCategory: null,
      defaultWarehouse: null,
      _count: { barcodes: 0, units: 0 },
    } as unknown as ItemListItemDto;
    const lists = [
      { id: 'retail', code: 'RETAIL', nameAr: 'التجزئة', nameEn: 'Retail', isActive: true, isSystem: true },
      { id: 'wholesale', code: 'WHOLESALE', nameAr: 'الجملة', nameEn: 'Wholesale', isActive: true, isSystem: true },
    ];
    api.fetch.mockImplementation((path: string) =>
      Promise.resolve(path.includes('/prices')
        ? {
            baseUnitId: 'unit-pcs',
            salePrice: '4.250',
            lists,
            units: [{
              unitId: 'unit-pcs',
              factorToBase: '1',
              unit: { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces', nameEn: null },
            }],
            items: [],
            resolved: [],
          }
        : lists),
    );
    api.update.mockReset().mockResolvedValue(ok({ ...item, baseUnitId: 'unit-box', salePrice: '5.750' }));
    await renderDialog(undefined, item);

    const baseUnit = [...document.querySelectorAll('.ant-form-item')].find((row) =>
      row.textContent?.includes(i18n.t('items.baseUnit')),
    )?.querySelector('.ant-select-selector');
    await chooseSelectOption(baseUnit!, 'BOX');
    const retailRow = [...document.querySelectorAll('tr')].find((row) => row.textContent?.includes('RETAIL'));
    const salePriceInput = retailRow?.querySelector<HTMLInputElement>('input');
    expect(salePriceInput).toBeDefined();
    setInputValue(salePriceInput!, '5.750');
    const save = [...document.querySelectorAll<HTMLButtonElement>('.form-dialog-footer button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    );
    await act(async () => save?.click());
    for (let attempt = 0; attempt < 50 && !api.update.mock.calls.length; attempt++) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(api.update).toHaveBeenCalledWith('item-1', expect.objectContaining({
      baseUnitId: 'unit-box',
      salePrice: '5.75',
    }));
  });

  it('omits hidden old-unit and Retail base rows from the price update', async () => {
    const item = {
      id: 'item-1',
      code: 'ITEM-1',
      nameAr: 'Item one',
      nameEn: null,
      description: null,
      itemGroupId: null,
      itemKind: 'STOCK',
      baseUnitId: 'unit-pcs',
      taxCategoryId: null,
      salePrice: '4.250',
      purchasePrice: null,
      minStock: '0',
      maxStock: null,
      defaultWarehouseId: null,
      salePriceIncludesTax: false,
      imageUrl: null,
      isActive: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      createdBy: null,
      updatedBy: null,
      baseUnit: { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces' },
      itemGroup: null,
      taxCategory: null,
      defaultWarehouse: null,
      _count: { barcodes: 0, units: 0 },
    } as unknown as ItemListItemDto;
    const lists = [
      { id: 'retail', code: 'RETAIL', nameAr: 'التجزئة', nameEn: 'Retail', isActive: true, isSystem: true },
      { id: 'wholesale', code: 'WHOLESALE', nameAr: 'الجملة', nameEn: 'Wholesale', isActive: true, isSystem: true },
    ];
    const priceData = {
      baseUnitId: 'unit-pcs',
      salePrice: '4.250',
      lists,
      units: [
        {
          unitId: 'unit-pcs',
          factorToBase: '1',
          unit: { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces', nameEn: null },
        },
        {
          unitId: 'unit-box',
          factorToBase: '12',
          unit: { id: 'unit-box', code: 'BOX', nameAr: 'Box', nameEn: null },
        },
      ],
      items: [
        { priceListId: 'wholesale', unitId: 'unit-pcs', price: '3.500' },
        { priceListId: 'retail', unitId: 'unit-box', price: '4.600' },
      ],
      resolved: [],
    };
    api.fetch.mockImplementation((path: string, options?: { method?: string; body?: string }) => {
      if (options?.method === 'PUT') {
        const prices = (JSON.parse(options.body ?? '{}') as {
          prices: { priceListId: string; unitId: string }[];
        }).prices;
        if (prices.some((row) => row.unitId === 'unit-pcs' || (row.priceListId === 'retail' && row.unitId === 'unit-box'))) {
          return Promise.reject(new Error('Price update contains a hidden or Retail base-unit row'));
        }
        return Promise.resolve({});
      }
      return Promise.resolve(path.includes('/prices') ? priceData : lists);
    });
    api.update.mockReset().mockResolvedValue(ok({ ...item, baseUnitId: 'unit-box' }));
    const onSaved = vi.fn();
    await renderDialog(undefined, item, undefined, onSaved);

    const baseUnit = [...document.querySelectorAll('.ant-form-item')].find((row) =>
      row.textContent?.includes(i18n.t('items.baseUnit')),
    )?.querySelector('.ant-select-selector');
    await chooseSelectOption(baseUnit!, 'BOX');
    const save = [...document.querySelectorAll<HTMLButtonElement>('.form-dialog-footer button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    );
    await act(async () => save?.click());
    for (let attempt = 0; attempt < 50 && !onSaved.mock.calls.length; attempt++) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }

    expect(api.update).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
    const putCall = api.fetch.mock.calls.find(([path, options]) =>
      path === '/api/v1/items/item-1/prices' &&
      (options as { method?: string } | undefined)?.method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const requestBody = JSON.parse((putCall![1] as { body: string }).body) as {
      prices: { priceListId: string; unitId: string }[];
    };
    expect(requestBody.prices).not.toContainEqual(expect.objectContaining({ unitId: 'unit-pcs' }));
    expect(requestBody.prices).not.toContainEqual(expect.objectContaining({
      priceListId: 'retail',
      unitId: 'unit-box',
    }));
  });

  it('keeps code, kind and base unit editable and includes them in an edit request', async () => {
    const item: ItemListItemDto = {
      id: 'item-1',
      tenantId: 'tenant-1',
      companyId: 'company-1',
      code: 'ITEM-1',
      nameAr: 'Item one',
      nameEn: null,
      description: null,
      itemGroupId: null,
      itemKind: 'STOCK',
      baseUnitId: 'unit-pcs',
      taxCategoryId: null,
      salePrice: null,
      purchasePrice: null,
      minStock: '0',
      maxStock: null,
      defaultWarehouseId: null,
      salePriceIncludesTax: false,
      imageUrl: null,
      isActive: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      createdBy: null,
      updatedBy: null,
      baseUnit: { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces' },
      itemGroup: null,
      taxCategory: null,
      defaultWarehouse: null,
      _count: { barcodes: 0, units: 0 },
    };
    api.update.mockReset().mockResolvedValue(ok(item));
    await renderDialog(undefined, item);

    const field = (label: string) =>
      [...document.querySelectorAll('.ant-form-item')].find((candidate) =>
        candidate.textContent?.includes(i18n.t(label)),
      );
    expect(field('items.code')?.querySelector('input')?.disabled).toBe(false);
    expect([...field('items.kind')!.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .every((input) => !input.disabled)).toBe(true);
    expect(field('items.baseUnit')?.querySelector('.ant-select')?.classList.contains('ant-select-disabled')).toBe(false);

    const save = [...document.querySelectorAll<HTMLButtonElement>('.form-dialog-footer button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    );
    await act(async () => save?.click());
    for (let attempt = 0; attempt < 50 && !api.update.mock.calls.length; attempt++) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(api.update).toHaveBeenCalledWith('item-1', expect.objectContaining({
      code: 'ITEM-1',
      itemKind: 'STOCK',
      baseUnitId: 'unit-pcs',
    }));
  });
});
