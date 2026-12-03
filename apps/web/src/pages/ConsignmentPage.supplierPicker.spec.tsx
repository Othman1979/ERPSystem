// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { PICKER_PAGE_SIZE } from '../components/RemoteSelect';
import { SEARCH_DEBOUNCE_MS } from '../hooks/usePagedQuery';

const api = vi.hoisted(() => ({ parties: vi.fn() }));
vi.mock('@erp/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@erp/api-client')>()),
  partiesControllerList: api.parties,
}));

const { ConsignmentSupplierPicker } = await import('./ConsignmentPage');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;

function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConsignmentSupplierPicker value={undefined} onChange={() => {}} />
      </QueryClientProvider>,
    );
  });
}

async function settle() {
  await act(async () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 50)));
}

beforeEach(() => {
  api.parties.mockReset().mockResolvedValue({
    data: { items: [] },
    status: 200,
    headers: new Headers(),
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
});

describe('ConsignmentSupplierPicker', () => {
  it('searches suppliers through the server using the standard picker page size', async () => {
    mount();
    await settle();
    expect(api.parties).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: PICKER_PAGE_SIZE, partyType: 'SUPPLIER' }),
      expect.anything(),
    );

    const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unlisted supplier');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();

    expect(api.parties).toHaveBeenCalledWith(
      expect.objectContaining({
        pageSize: PICKER_PAGE_SIZE,
        partyType: 'SUPPLIER',
        q: 'Unlisted supplier',
      }),
      expect.anything(),
    );
  });
});
