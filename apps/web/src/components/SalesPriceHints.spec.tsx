// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiFetchData } from '@erp/api-client';
import i18n from '../i18n';
import { SalesPriceHint, SalesPriceHintsProvider } from './SalesPriceHints';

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
        <SalesPriceHintsProvider
          lines={[
            { itemId: '1' },
            { itemId: '2', itemUnitId: '19' },
          ]}
          customerId={customerId}
        >
          <div>
            <SalesPriceHint itemId="1" customerId={customerId}>
              <input aria-label="sales item 1" />
            </SalesPriceHint>
            <SalesPriceHint itemId="2" itemUnitId="19" customerId={customerId} pricesIncludeTax>
              <input aria-label="sales item 2" />
            </SalesPriceHint>
          </div>
        </SalesPriceHintsProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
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
  it('batches lines and formats tax-aware per-line history', async () => {
    vi.mocked(apiFetchData).mockResolvedValueOnce({ lines: [
      {
        itemId: '1',
        itemUnitId: null,
        lastSale: {
          unitPrice: '1.250',
          unitPriceInclTax: '1.450',
          invoiceDate: '2026-11-10',
          invoiceNo: 'S-1',
          customer: { code: 'CUS-1', nameAr: 'عميل واحد', nameEn: 'Customer one' },
        },
        lastSaleToCustomer: {
          unitPrice: '1.100',
          unitPriceInclTax: '1.200',
          invoiceDate: '2026-11-10',
          invoiceNo: 'S-2',
          customer: { code: 'CUS-1', nameAr: 'عميل واحد', nameEn: 'Customer one' },
        },
      },
      {
        itemId: '2',
        itemUnitId: '19',
        lastSale: {
          unitPrice: '2.000',
          unitPriceInclTax: '2.320',
          invoiceDate: '2026-11-09',
          invoiceNo: 'S-3',
          customer: { code: 'CUS-2', nameAr: 'عميل اثنان', nameEn: 'Customer two' },
        },
        lastSaleToCustomer: null,
      },
    ] } as never);

    const container = await renderHints('customer-1');

    expect(apiFetchData).toHaveBeenCalledTimes(1);
    expect(apiFetchData).toHaveBeenCalledWith(
      '/api/v1/sales/price-hints',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          lines: [{ itemId: '1' }, { itemId: '2', itemUnitId: '19' }],
          customerId: 'customer-1',
        }),
      }),
    );
    expect(document.body.querySelector('.invoice-line-hint-row')).toBeNull();
    act(() => container.querySelector<HTMLInputElement>('[aria-label="sales item 1"]')!.focus());
    const firstHint = document.body.querySelector('.ant-popover:not(.ant-zoom-big-leave) [data-testid="sales-price-hint"]');
    expect(firstHint?.textContent).toContain('Last sale: 1.250 (10/11/2026 – CUS-1 — Customer one)');
    expect(firstHint?.textContent).toContain('Last sale to this customer: 1.100 (10/11/2026)');
    act(() => container.querySelector<HTMLInputElement>('[aria-label="sales item 2"]')!.focus());
    const secondHint = document.body.querySelector('.ant-popover:not(.ant-zoom-big-leave) [data-testid="sales-price-hint"]');
    expect(secondHint?.textContent).toContain('Last sale: 2.320 (09/11/2026 – CUS-2 — Customer two)');
    expect(secondHint?.textContent).toContain('No previous sales for this customer');
  });

  it('renders nothing when there is no history and no customer', async () => {
    vi.mocked(apiFetchData).mockResolvedValueOnce({
      lines: [{ itemId: '1', itemUnitId: null, lastSale: null, lastSaleToCustomer: null }],
    } as never);
    const container = await renderHints();
    act(() => container.querySelector<HTMLInputElement>('[aria-label="sales item 1"]')!.focus());
    expect(document.body.querySelector('[data-testid="sales-price-hint"]')).toBeNull();
    expect(document.body.querySelector('.invoice-line-hint-row')).toBeNull();
  });
});
