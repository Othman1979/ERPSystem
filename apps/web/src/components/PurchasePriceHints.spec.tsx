// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiFetchData } from '@erp/api-client';
import i18n from '../i18n';
import { PurchasePriceHint, PurchasePriceHintsProvider, type PurchasePriceHintLine } from './PurchasePriceHints';

vi.mock('@erp/api-client', () => ({ apiFetchData: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line = (itemId: string): PurchasePriceHintLine => ({
  itemId,
  itemUnitId: null,
  lastPurchase: {
    unitPrice: '1.25',
    unitPriceInclTax: '1.45',
    date: '2026-02-01',
    supplierName: 'المورد الثاني',
    supplierNameEn: 'Supplier Two',
    invoiceDocNo: 'INV-1',
  },
  lastFromSupplier: {
    unitPrice: '1.5',
    unitPriceInclTax: '1.74',
    date: '2026-01-15',
    supplierName: 'المورد الأول',
    supplierNameEn: 'Supplier One',
    invoiceDocNo: 'INV-2',
  },
  avgCost: '1',
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function renderHints(lines: string[], children: ReactNode, supplierId?: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <PurchasePriceHintsProvider lines={lines.map((itemId) => ({ itemId }))} supplierId={supplierId}>
          {children}
        </PurchasePriceHintsProvider>
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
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

describe('PurchasePriceHint', () => {
  it('renders three-decimal prices, localized supplier names and DD/MM/YYYY dates from one batch', async () => {
    vi.mocked(apiFetchData).mockResolvedValueOnce({ lines: [line('1'), line('2')] } as never);

    const container = await renderHints(
      ['1', '2'],
      <>
        <PurchasePriceHint itemId="1" supplierId="supplier" />
        <PurchasePriceHint itemId="2" supplierId="supplier" />
      </>,
      'supplier',
    );

    expect(apiFetchData).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('01/02/2026');
    expect(container.querySelectorAll('[data-testid="purchase-price-hint"]')).toHaveLength(2);
    expect(container.textContent).toContain('1.250');
    expect(container.textContent).toContain('Supplier Two');
  });

  it.each([
    { pricesIncludeTax: false, expectedPrice: '1.25' },
    { pricesIncludeTax: true, expectedPrice: '1.45' },
  ])('uses the company tax setting for the request price ($pricesIncludeTax)', async ({ pricesIncludeTax, expectedPrice }) => {
    vi.mocked(apiFetchData).mockResolvedValueOnce({ lines: [line('1')] } as never);
    const usePrice = vi.fn();

    const container = await renderHints(
      ['1'],
      <PurchasePriceHint
        itemId="1"
        showSupplier={false}
        pricesIncludeTax={pricesIncludeTax}
        onUseLastPurchase={usePrice}
      />,
    );

    expect(container.textContent).toContain('Last purchase');
    expect(container.textContent).not.toContain('Last from this supplier');
    expect(container.textContent).toContain('1.250');
    expect(container.textContent).not.toContain('1.450');
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Use last price"]')?.click());
    expect(usePrice).toHaveBeenCalledWith(expectedPrice);
  });
});
