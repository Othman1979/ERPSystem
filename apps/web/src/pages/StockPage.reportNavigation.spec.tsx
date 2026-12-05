// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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

const api = vi.hoisted(() => ({
  balances: vi.fn(),
  valuation: vi.fn(),
}));

vi.mock('./stock/stockHooks', () => ({
  itemOptionsOf: () => [],
  useApiMessage: () => ({
    apiMessage: { success: vi.fn(), error: vi.fn() },
    contextHolder: null,
    show: vi.fn(),
    ok: vi.fn(),
  }),
  useLookups: () => ({
    warehouses: { data: [] },
    whOptions: [],
    ownedWhOptions: [],
    warehouseLabel: (code: string) => code,
  }),
  useStockItemPicker: () => ({
    withSelected: () => [],
    onSearch: vi.fn(),
  }),
}));

vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  stockReportsControllerBalances: (...args: unknown[]) => api.balances(...args),
  stockReportsControllerValuation: (...args: unknown[]) => api.valuation(...args),
}));

const { StockPage } = await import('./StockPage');

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function mount(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <AntApp>
          <MemoryRouter initialEntries={[path]}>
            <StockPage />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = undefined;
  host = undefined;
});

describe('StockPage report navigation', () => {
  it('keeps movements and valuation out of the default tab strip', async () => {
    api.balances.mockResolvedValue({ data: [] });
    await mount('/stock');

    const tabLabels = [...(host?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].map((tab) => tab.textContent);
    expect(tabLabels).not.toContain(i18n.t('stock.movements'));
    expect(tabLabels).not.toContain(i18n.t('stock.valuation'));
  });

  it('renders valuation as a standalone report from the query tab', async () => {
    api.valuation.mockResolvedValue({ data: { rows: [], totalValue: '0.000' } });
    await mount('/stock?tab=valuation');

    expect(host?.querySelector('.page-header h4')?.textContent).toBe(i18n.t('stock.valuation'));
    expect(host?.querySelector('[role="tab"]')).toBeNull();
    expect(api.valuation).toHaveBeenCalled();
  });
});
