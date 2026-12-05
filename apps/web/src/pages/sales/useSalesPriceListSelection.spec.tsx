// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiFetchData, partiesControllerGet } from '@erp/api-client';
import i18n from '../../i18n';
import { repriceSalesLinesByList } from './customerPricing';
import { useSalesPriceListSelection, type SalesPriceList } from './useSalesPriceListSelection';

vi.mock('@erp/api-client', () => ({
  apiFetchData: vi.fn(),
  partiesControllerGet: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lists: SalesPriceList[] = [
  { id: 'retail', code: 'RETAIL', nameAr: 'مفرق', nameEn: 'Retail', isActive: true },
  { id: 'wholesale', code: 'WHOLESALE', nameAr: 'جملة', nameEn: 'Wholesale', isActive: true },
  { id: 'manual', code: 'PROMO', nameAr: 'عرض', nameEn: 'Promotion', isActive: true },
  { id: 'p115', code: 'P115', nameAr: 'قائمة ١١٥', nameEn: 'Price list 115', isActive: true },
];

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function Harness({
  initialId,
  customerId,
  restoreListId,
  restoreCustomerId,
}: {
  initialId?: string;
  customerId?: string;
  restoreListId?: string;
  restoreCustomerId?: string;
}) {
  const [restoredCustomerId, setRestoredCustomerId] = useState<string | undefined>();
  const selection = useSalesPriceListSelection(initialId, customerId ?? restoredCustomerId);
  const restored = useRef(false);
  useEffect(() => {
    if (!restoreListId || !restoreCustomerId || restored.current) return;
    selection.setPriceListId(restoreListId, { forCustomerId: restoreCustomerId });
    setRestoredCustomerId(restoreCustomerId);
    restored.current = true;
  }, [restoreCustomerId, restoreListId, selection.setPriceListId]);
  const [lines, setLines] = useState([{ itemId: 'item-1', unitPrice: '1.000' }]);
  const previous = useRef(new Map([['item-1:', '1.000']]));
  useEffect(() => {
    const nextPrice =
      selection.priceListId === 'wholesale'
        ? '1.150'
        : selection.priceListId === 'manual'
          ? '1.350'
          : selection.priceListId === 'p115'
            ? '1.115'
            : '1.000';
    const next = new Map([['item-1:', nextPrice]]);
    const previousPrices = previous.current;
    setLines((current) => repriceSalesLinesByList(current, previousPrices, next));
    previous.current = next;
  }, [selection.priceListId]);
  return (
    <>
      <span data-testid="price-list">{selection.selected?.code ?? ''}</span>
      <span data-testid="line-price">{lines[0]?.unitPrice}</span>
      <button onClick={() => selection.setPriceListId('manual')}>Choose manual list</button>
    </>
  );
}

async function renderHarness(props: {
  initialId?: string;
  customerId?: string;
  restoreListId?: string;
  restoreCustomerId?: string;
}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (next: typeof props) =>
    act(() => {
      root!.render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <Harness {...next} />
        </QueryClientProvider>,
      );
    });
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  render(props);
  await settle();
  return { container: host, rerender: render, settle };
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

describe('sales customer price-list selection', () => {
  it('applies a delayed customer default and reprices untouched lines', async () => {
    vi.mocked(apiFetchData).mockResolvedValue(lists as never);
    let resolveParty!: (response: { data: { id: string; defaultPriceListId: string } }) => void;
    vi.mocked(partiesControllerGet).mockReturnValue(
      new Promise((resolve) => {
        resolveParty = resolve;
      }) as never,
    );
    const { container, rerender, settle } = await renderHarness({});

    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('RETAIL');
    rerender({ customerId: 'customer-1' });
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('RETAIL');
    await act(async () => {
      resolveParty({ data: { id: 'customer-1', defaultPriceListId: 'wholesale' } });
    });
    await settle();

    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('WHOLESALE');
    expect(container.querySelector('[data-testid="line-price"]')?.textContent).toBe('1.150');
  });

  it('keeps a manual choice while the customer default is pending until the next customer change', async () => {
    vi.mocked(apiFetchData).mockResolvedValue(lists as never);
    const resolvers = new Map<
      string,
      (response: { data: { id: string; defaultPriceListId: string } }) => void
    >();
    vi.mocked(partiesControllerGet).mockImplementation(
      (id) =>
        new Promise<{ data: { id: string; defaultPriceListId: string } }>((resolve) => {
          resolvers.set(id, resolve);
        }) as never,
    );
    const { container, rerender, settle } = await renderHarness({});

    rerender({ customerId: 'customer-1' });
    await settle();
    act(() => {
      container.querySelector('button')!.click();
    });
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('PROMO');

    await act(async () => {
      resolvers.get('customer-1')!({ data: { id: 'customer-1', defaultPriceListId: 'wholesale' } });
    });
    await settle();
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('PROMO');

    rerender({ customerId: 'customer-2' });
    await settle();
    await act(async () => {
      resolvers.get('customer-2')!({ data: { id: 'customer-2', defaultPriceListId: 'wholesale' } });
    });
    await settle();
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('WHOLESALE');
  });

  it('keeps a saved draft list and a manual choice', async () => {
    vi.mocked(apiFetchData).mockResolvedValue(lists as never);
    vi.mocked(partiesControllerGet).mockResolvedValue({
      data: { id: 'customer-1', defaultPriceListId: 'retail' },
    } as never);
    const saved = await renderHarness({ initialId: 'wholesale', customerId: 'customer-1' });
    await saved.settle();
    expect(saved.container.querySelector('[data-testid="price-list"]')?.textContent).toBe(
      'WHOLESALE',
    );

    act(() => {
      saved.container.querySelector('button')!.click();
    });
    expect(saved.container.querySelector('[data-testid="price-list"]')?.textContent).toBe('PROMO');
    await saved.settle();
    expect(saved.container.querySelector('[data-testid="price-list"]')?.textContent).toBe('PROMO');
  });

  it('keeps a restored draft list when the customer default arrives later', async () => {
    vi.mocked(apiFetchData).mockResolvedValue(lists as never);
    let resolveParty!: (response: { data: { id: string; defaultPriceListId: string } }) => void;
    vi.mocked(partiesControllerGet).mockReturnValue(
      new Promise((resolve) => {
        resolveParty = resolve;
      }) as never,
    );
    const { container, settle } = await renderHarness({
      restoreCustomerId: 'customer-1',
      restoreListId: 'p115',
    });
    await settle();
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('P115');

    await act(async () => {
      resolveParty({ data: { id: 'customer-1', defaultPriceListId: 'wholesale' } });
    });
    await settle();
    expect(container.querySelector('[data-testid="price-list"]')?.textContent).toBe('P115');
  });
});
