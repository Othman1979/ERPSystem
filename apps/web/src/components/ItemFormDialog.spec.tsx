// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
const api = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  catalogControllerUpdateItem: (...args: unknown[]) => api.update(...args),
  catalogControllerListGroups: () => ok([]),
  settingsControllerListTaxCategories: () => ok([]),
  settingsControllerListUnits: () => ok([
    { id: 'unit-pcs', code: 'PCS', nameAr: 'Pieces' },
    { id: 'unit-box', code: 'BOX', nameAr: 'Box' },
  ]),
  warehousesControllerList: () => ok([]),
}));

const { ItemFormDialog } = await import('./ItemFormDialog');
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
});

const renderDialog = async (
  excludeKinds?: ('STOCK' | 'MANUFACTURED' | 'RECIPE' | 'SERVICE')[],
  editing?: ItemListItemDto,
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
            excludeKinds={excludeKinds}
            onSaved={() => undefined}
            onCancel={() => undefined}
          />
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
};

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
