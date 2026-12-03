// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
window.requestAnimationFrame ??= (callback) => window.setTimeout(() => callback(Date.now()), 0);
window.cancelAnimationFrame ??= (handle) => window.clearTimeout(handle);

const ok = <T,>(data: T) => Promise.resolve({ data, status: 200, headers: new Headers() });
const createParty = vi.hoisted(() => vi.fn());
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  partiesControllerCreate: (body: unknown) => createParty(body),
}));

const { PartyFormDialog } = await import('./PartyFormDialog');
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
  createParty.mockClear();
});

async function mount(partyType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH', supplierTaxTreatment = 'STANDARD') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <AntApp>
          <PartyFormDialog
            open
            initialValues={{ code: 'SUP-1', nameAr: 'Supplier', partyType, supplierTaxTreatment: supplierTaxTreatment as 'STANDARD' | 'ZERO_RATED' | 'EXEMPT' }}
            onSaved={() => undefined}
            onCancel={() => undefined}
          />
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
  return { client };
}

describe('PartyFormDialog supplier tax treatment', () => {
  it('shows the supplier treatment for suppliers and BOTH, but not customers', async () => {
    await mount('SUPPLIER', 'EXEMPT');
    expect(document.querySelector('.ant-modal')?.textContent).toContain(i18n.t('parties.supplierTaxTreatment'));

    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
    await mount('CUSTOMER');
    expect(document.querySelector('.ant-modal')?.textContent).not.toContain(i18n.t('parties.supplierTaxTreatment'));

    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
    await mount('BOTH', 'ZERO_RATED');
    expect(document.querySelector('.ant-modal')?.textContent).toContain(i18n.t('parties.supplierTaxTreatment'));
    expect(document.querySelector('.ant-modal')?.textContent).toContain(i18n.t('parties.supplierTaxTreatment_ZERO_RATED'));
  });

  it('submits the selected supplier treatment in the create request', async () => {
    createParty.mockImplementation((body: object) => ok({ id: 'p1', ...body }));
    await mount('SUPPLIER', 'EXEMPT');
    act(() => document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')?.click());
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    expect(createParty).toHaveBeenCalledWith(expect.objectContaining({
      code: 'SUP-1',
      nameAr: 'Supplier',
      partyType: 'SUPPLIER',
      supplierTaxTreatment: 'EXEMPT',
    }));
  });
});
