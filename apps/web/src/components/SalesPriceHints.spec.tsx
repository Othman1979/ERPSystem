// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiFetchData } from '@erp/api-client';
import i18n from '../i18n';
import { SalesPriceHints } from './SalesPriceHints';

vi.mock('@erp/api-client', () => ({ apiFetchData: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function renderHints(customerId?: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SalesPriceHints
          lines={[
            { key: 1, itemId: '1' },
            { key: 2, itemId: '2', itemUnitId: 'box' },
          ]}
          customerId={customerId}
          itemLabel={(itemId) => `Item ${itemId}`}
        />
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  return host;
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('SalesPriceHints', () => {
  it('batches requested units and renders informational customer and general history', async () => {
    vi.mocked(apiFetchData).mockResolvedValueOnce({ lines: [
      {
        itemId: '1',
        itemUnitId: null,
        lastSale: {
          unitPrice: '1.250',
          unitPriceInclTax: '1.450',
          invoiceDate: '2026-02-01',
          invoiceNo: 'S-1',
          customer: { code: 'CUS-1', nameAr: 'Customer one' },
        },
        lastSaleToCustomer: {
          unitPrice: '1.100',
          unitPriceInclTax: '1.276',
          invoiceDate: '2026-01-15',
          invoiceNo: 'S-2',
          customer: { code: 'CUS-1', nameAr: 'Customer one' },
        },
      },
      { itemId: '2', itemUnitId: 'box', lastSale: null, lastSaleToCustomer: null },
    ] } as never);

    const container = await renderHints('customer-1');

    expect(apiFetchData).toHaveBeenCalledTimes(1);
    expect(apiFetchData).toHaveBeenCalledWith(
      '/api/v1/sales/price-hints',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          lines: [{ itemId: '1' }, { itemId: '2', itemUnitId: 'box' }],
          customerId: 'customer-1',
        }),
      }),
    );
    expect(container.textContent).toContain('1.250');
    expect(container.textContent).toContain('Last sale to this customer');
    expect(container.textContent).toContain('No posted sales history.');
  });
});
