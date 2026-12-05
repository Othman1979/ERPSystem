// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiFetchData } from '@erp/api-client';
import i18n from '../../i18n';
import { SalesLinesGrid, type SalesLineDraft } from './SalesLinesGrid';
import { useSalesPriceListPrices } from './useSalesPriceListPrices';

vi.mock('@erp/api-client', () => ({ apiFetchData: vi.fn() }));
vi.mock('../../components/UnitCell', () => ({
  UnitCell: ({ itemId, onChange }: { itemId?: string; onChange: (itemUnitId: string | undefined) => void }) =>
    itemId ? <button onClick={() => onChange('19')}>Choose carton</button> : null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function Harness({ onPriceSuggested }: { onPriceSuggested: (itemId: string, unitId: string | undefined, price: string) => void }) {
  const [lines, setLines] = useState<SalesLineDraft[]>([
    { key: 1, itemId: 'item-1', unitPrice: '1.000' },
  ]);
  const resolved = useSalesPriceListPrices('list-1', true, lines);
  const priceOf = (itemId: string, itemUnitId?: string) =>
    resolved.prices.get(itemId)?.get(itemUnitId ?? '') ?? undefined;
  return (
    <>
      <SalesLinesGrid
        lines={lines}
        onChange={setLines}
        itemOptions={[{ value: 'item-1', label: 'Item 1' }]}
        onItemSearch={() => undefined}
        priceOf={priceOf}
        onPriceSuggested={onPriceSuggested}
        nextKey={() => 2}
        priceGaps={new Set()}
      />
      <span data-testid="line-price">{lines[0]?.unitPrice}</span>
    </>
  );
}

async function renderGrid(onPriceSuggested = vi.fn()) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Harness onPriceSuggested={onPriceSuggested} />
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return { container: host, onPriceSuggested };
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

describe('sales price-list unit resolution', () => {
  it('uses ItemUnit ids when changing a line to a carton unit', async () => {
    vi.mocked(apiFetchData).mockResolvedValueOnce([
      {
        itemId: 'item-1',
        units: [
          { unitId: '5', itemUnitId: null, price: '1.000', source: 'LIST' },
          { unitId: '7', itemUnitId: '19', price: '11.500', source: 'LIST' },
        ],
      },
    ] as never);

    const { container, onPriceSuggested } = await renderGrid();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(apiFetchData).toHaveBeenCalledWith(
      '/api/v1/price-lists/list-1/item-prices?itemIds=item-1',
      expect.any(Object),
    );
    expect(container.querySelector('[data-testid="line-price"]')?.textContent).toBe('1.000');
    expect(container.querySelector('.invoice-line-hint-row')).toBeNull();
    const chooseCarton = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Choose carton');
    expect(chooseCarton).toBeDefined();
    await act(() => chooseCarton!.click());
    expect(container.querySelector('[data-testid="line-price"]')?.textContent).toBe('11.500');
    expect(onPriceSuggested).toHaveBeenCalledWith('item-1', '19', '11.500');
  });
});
