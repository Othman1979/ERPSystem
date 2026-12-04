// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
const page = <T,>(items: T[]) => ok({ items, total: items.length, page: 1, pageSize: 25 });
const permissions = vi.hoisted(() => ({ edit: true }));
const adjustmentList = vi.fn();
const adjustmentGet = vi.fn();
const adjustmentUpdate = vi.fn();

const WAREHOUSE = {
  id: 'warehouse-1',
  code: 'W1',
  nameAr: 'المستودع',
  nameEn: 'Warehouse',
  isActive: true,
  consignmentSupplierId: null,
};
const ITEM = {
  id: 'item-1',
  code: 'ITEM-1',
  nameAr: 'صنف',
  nameEn: 'Item',
  itemKind: 'STOCKED',
  baseUnitId: 'unit-1',
};
const DRAFT_ADJUSTMENT = {
  id: 'adjustment-1',
  docNo: null,
  adjustmentDate: '2026-03-01',
  adjustmentType: 'IN',
  status: 'DRAFT',
  warehouseId: WAREHOUSE.id,
  warehouse: WAREHOUSE,
  branch: null,
  description: 'Opening stock',
  lines: [{
    id: 'adjustment-line-1',
    lineNo: 1,
    itemId: ITEM.id,
    item: ITEM,
    qtyIn: '2',
    qtyOut: '0',
    unitCost: '3',
    description: 'Counted stock',
  }],
};

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ can: () => permissions.edit, me: null }),
}));
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  stockDocumentsControllerListAdjustments: (...args: unknown[]) => adjustmentList(...args),
  stockDocumentsControllerGetAdjustment: (...args: unknown[]) => adjustmentGet(...args),
  stockDocumentsControllerUpdateAdjustment: (...args: unknown[]) => adjustmentUpdate(...args),
  warehousesControllerList: () => ok([WAREHOUSE]),
  catalogControllerListItems: () => page([ITEM]),
}));

const { StockPage } = await import('./StockPage');
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  permissions.edit = true;
  adjustmentList.mockReset().mockImplementation(() =>
    page([DRAFT_ADJUSTMENT, { ...DRAFT_ADJUSTMENT, id: 'posted-adjustment', status: 'POSTED' }]),
  );
  adjustmentGet.mockReset().mockImplementation(() => ok(DRAFT_ADJUSTMENT));
  adjustmentUpdate.mockReset().mockImplementation(() => ok(DRAFT_ADJUSTMENT));
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
});

const settle = (ms = 400) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function renderPage() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <AntApp>
          <MemoryRouter initialEntries={['/stock?tab=adjustments']}>
            <StockPage />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

describe('StockPage draft adjustment editing', () => {
  it('loads each selected draft header when editing drafts in sequence', async () => {
    const second = {
      ...DRAFT_ADJUSTMENT,
      id: 'adjustment-2',
      adjustmentDate: '2026-04-02',
      adjustmentType: 'OUT',
      description: 'Second header',
    };
    adjustmentList.mockImplementation(() => page([DRAFT_ADJUSTMENT, second]));
    adjustmentGet.mockImplementation((id: string) => ok(id === second.id ? second : DRAFT_ADJUSTMENT));
    await renderPage();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
    await settle();
    act(() => host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t('common.back')}"]`)!.click());
    await settle();
    act(() => host.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit"]')[1]!.click());
    await settle();
    expect([...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === 'Second header')).toBe(true);
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    )!;
    act(() => save.click());
    await settle();
    expect(adjustmentUpdate).toHaveBeenCalledWith(
      'adjustment-2',
      expect.objectContaining({ adjustmentDate: '2026-04-02', description: 'Second header' }),
    );
  });

  it('shows a pencil only on draft rows and saves the fresh detail through PUT', async () => {
    await renderPage();
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
    await settle();
    expect(adjustmentGet).toHaveBeenCalledWith('adjustment-1');
    expect(host.textContent).toContain(i18n.t('common.edit'));
    expect([...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === '2')).toBe(true);

    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    )!;
    act(() => save.click());
    await settle();
    expect(adjustmentUpdate).toHaveBeenCalledWith(
      'adjustment-1',
      expect.objectContaining({
        adjustmentDate: '2026-03-01',
        warehouseId: WAREHOUSE.id,
        lines: [expect.objectContaining({ itemId: ITEM.id, qty: '2', unitCost: '3' })],
      }),
    );
  });

  it('hides the pencil without stock-movement permission', async () => {
    permissions.edit = false;
    await renderPage();
    expect(host.querySelector('button[aria-label="Edit"]')).toBeNull();
  });
});
