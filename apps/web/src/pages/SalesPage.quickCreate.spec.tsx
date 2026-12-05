// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@erp/api-client';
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
const EXISTING_CUSTOMER = {
  id: 'customer-1',
  code: 'C-1',
  nameAr: 'عميل موجود',
  nameEn: 'Existing customer',
  partyType: 'CUSTOMER',
  isActive: true,
};
const NEW_CUSTOMER = {
  id: 'customer-2',
  code: 'C-2',
  nameAr: 'عميل جديد',
  nameEn: 'New customer',
  partyType: 'CUSTOMER',
  isActive: true,
};
const QUICK_ITEM = {
  id: 'item-quick',
  code: 'I-QUICK',
  nameAr: 'صنف سريع',
  nameEn: 'Quick item',
  itemKind: 'STOCK',
  salePrice: '116.000',
  taxCategoryId: 'tax16',
};
const customerTaxMocks = vi.hoisted(() => ({
  treatment: 'STANDARD' as 'STANDARD' | 'EXPORT',
  pricesIncludeTax: false,
}));
const DRAFT_INVOICE = {
  id: 'invoice-1',
  invoiceNo: null,
  status: 'DRAFT',
  invoiceDate: '2026-01-01',
  dueDate: null,
  customerId: EXISTING_CUSTOMER.id,
  customer: EXISTING_CUSTOMER,
  warehouseId: 'warehouse-1',
  warehouse: { id: 'warehouse-1', code: 'W-1', nameAr: 'مستودع', nameEn: 'Warehouse' },
  paymentType: 'CREDIT',
  cashAccountId: null,
  grandTotal: '100.000',
  paidAmount: '0.000',
  netTotal: '100.000',
  invoiceDiscountAmount: '0.000',
  invoiceDiscountType: null,
  invoiceDiscountValue: null,
  costCenterId: null,
  lines: [
    {
      id: 'sales-line-1',
      lineNo: 1,
      itemId: 'item-1',
      item: { id: 'item-1', code: 'ITEM-1', nameAr: 'Item 1', nameEn: 'Item 1', baseUnitId: 'unit-1', itemKind: 'STOCKED' },
      qtyBase: '3',
      unitPrice: '12.000000',
      discountPct: '0',
    },
  ],
  einvoice: null,
};
const DRAFT_RETURN = {
  id: 'return-1',
  returnNo: null,
  status: 'DRAFT',
  returnDate: '2026-01-01',
  originalInvoiceId: 'invoice-1',
  originalInvoice: { id: 'invoice-1', invoiceNo: null },
  customer: EXISTING_CUSTOMER,
  refundType: 'CREDIT',
  cashAccountId: null,
  costCenterId: null,
  reason: 'Damaged',
  grandTotal: '12.000',
  lines: [{
    id: 'return-line-1',
    originalLineId: 'sales-line-1',
    qty: '1',
    qtyBase: '1',
    lineTotal: '12.000',
    originalLine: { lineNo: 1 },
    item: DRAFT_INVOICE.lines[0].item,
  }],
};
const liveRefreshMocks = vi.hoisted(() => ({
  holder: null as null | { userName: string; acquiredAt: string; expiresAt: string; mine: boolean },
  getInvoice: vi.fn(),
  getReturn: vi.fn(),
  updateReturn: vi.fn(),
  postInvoice: vi.fn(),
  acquire: vi.fn(),
  heartbeat: vi.fn(),
  release: vi.fn(),
  rows: [] as Record<string, unknown>[],
  canSalesReturn: true,
}));
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  accountingControllerListAccounts: () => ok([]),
  catalogControllerListItems: () => ok({ items: [], total: 0, page: 1, pageSize: 20 }),
  partiesControllerGet: () => ok({ taxTreatment: customerTaxMocks.treatment }),
  companyControllerGet: () => ok({ costCentersEnabled: false }),
  partiesControllerList: (params: { q?: string }) =>
    ok({
      items: params.q?.toLowerCase().includes('missing') ? [] : [EXISTING_CUSTOMER],
      total: params.q?.toLowerCase().includes('missing') ? 0 : 1,
      page: 1,
      pageSize: 20,
    }),
  settingsControllerListTaxCategories: () => ok([{ id: 'tax16', rate: '16', isDefault: true }]),
  warehousesControllerList: () =>
    ok([{ id: 'warehouse-1', code: 'W-1', nameAr: 'مستودع', nameEn: 'Warehouse', isActive: true }]),
  salesControllerListInvoices: () => ok({ items: [], total: 0, page: 1, pageSize: 25 }),
  salesControllerGetReturn: liveRefreshMocks.getReturn,
  salesControllerUpdateReturn: liveRefreshMocks.updateReturn,
  salesControllerGetInvoice: liveRefreshMocks.getInvoice,
  salesControllerPostInvoice: liveRefreshMocks.postInvoice,
  documentLocksControllerAcquire: liveRefreshMocks.acquire,
  documentLocksControllerHeartbeat: liveRefreshMocks.heartbeat,
  documentLocksControllerRelease: liveRefreshMocks.release,
}));
vi.mock('../hooks/useDocumentLockStatus', () => ({
  useDocumentLockStatus: () => ({
    data: { holder: liveRefreshMocks.holder },
    refetch: vi.fn(),
  }),
}));
vi.mock('./sales/useCustomerTaxTreatment', () => ({
  useCustomerTaxTreatment: () => customerTaxMocks.treatment,
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    can: (permission: string) => permission !== 'sales.return' || liveRefreshMocks.canSalesReturn,
    me: { user: { id: 'user-a' }, currentTenant: { tenantId: 'tenant-a' } },
    companyId: 'company-a',
  }),
}));
vi.mock('../components/CompanyProfileForm', () => ({
  useCompany: () => ({
    data: { costCentersEnabled: false, pricesIncludeTax: customerTaxMocks.pricesIncludeTax },
    isSuccess: true,
  }),
}));
vi.mock('../hooks/useAccounts', () => ({
  selectCashBank: (rows: unknown[]) => rows,
  useAccounts: () => ({ data: [] }),
}));
vi.mock('../hooks/usePagedQuery', async (original) => ({
  ...(await original<typeof import('../hooks/usePagedQuery')>()),
  usePagedQuery: () => ({
    query: { isLoading: false, isError: false, isSuccess: true, data: { items: [], total: 0 } },
    rows: liveRefreshMocks.rows,
    total: 0,
    search: '',
    setSearch: () => undefined,
    sortOrderOf: () => undefined,
    pagination: { current: 1, pageSize: 25, total: 0 },
    onTableChange: () => undefined,
  }),
}));
vi.mock('../components/PartyFormDialog', () => ({
  PartyFormDialog: (props: {
    open: boolean;
    initialValues?: { nameAr?: string };
    onSaved: (created: typeof NEW_CUSTOMER) => void;
  }) =>
    props.open ? (
      <div role="dialog">
        <span>{props.initialValues?.nameAr}</span>
        <button onClick={() => props.onSaved(NEW_CUSTOMER)}>Save mocked customer</button>
      </div>
    ) : null,
}));
vi.mock('../components/ItemFormDialog', () => ({
  ItemFormDialog: (props: {
    open: boolean;
    initialValues?: { nameAr?: string };
    onSaved: (created: typeof QUICK_ITEM) => void;
  }) =>
    props.open ? (
      <div role="dialog">
        <span>{props.initialValues?.nameAr}</span>
        <button onClick={() => props.onSaved(QUICK_ITEM)}>Save mocked item</button>
      </div>
    ) : null,
}));

const { SalesPage } = await import('./SalesPage');
let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  localStorage.clear();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

beforeEach(() => {
  customerTaxMocks.treatment = 'STANDARD';
  customerTaxMocks.pricesIncludeTax = false;
  liveRefreshMocks.holder = null;
  liveRefreshMocks.rows = [];
  liveRefreshMocks.canSalesReturn = true;
  liveRefreshMocks.getInvoice.mockReset().mockImplementation(() => ok(DRAFT_INVOICE));
  liveRefreshMocks.getReturn.mockReset().mockImplementation(() => ok(DRAFT_RETURN));
  liveRefreshMocks.updateReturn.mockReset().mockImplementation(() => ok(DRAFT_RETURN));
  liveRefreshMocks.postInvoice.mockReset().mockResolvedValue({});
  liveRefreshMocks.acquire.mockReset().mockResolvedValue({});
  liveRefreshMocks.heartbeat.mockReset().mockResolvedValue({});
  liveRefreshMocks.release.mockReset().mockResolvedValue({});
});

const settle = (ms = 400) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function renderPage(entry: string, client?: QueryClient) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AntApp>
          <MemoryRouter initialEntries={[entry]}>
            <SalesPage />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  return queryClient;
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('SalesPage customer quick-create', () => {
  it('creates a customer from the invoice picker and selects it', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <AntApp>
            <MemoryRouter initialEntries={['/sales']}>
              <SalesPage />
            </MemoryRouter>
          </AntApp>
        </QueryClientProvider>,
      ),
    );
    await settle();
    const newInvoice = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('sales.newInvoice')),
    )!;
    act(() => newInvoice.click());
    await settle();

    const customerInput = host.querySelector<HTMLInputElement>('.ant-select input')!;
    act(() => customerInput.focus());
    act(() => customerInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    type(customerInput, 'missing customer');
    await settle(450);
    const createAction = document.querySelector<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"]) .grid-select-create-new',
    )!;
    act(() => createAction.click());
    expect(document.body.textContent).toContain('missing customer');

    const save = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Save mocked customer'),
    )!;
    act(() => save.click());
    await settle(50);
    expect(host.querySelector('.ant-select')?.textContent).toContain('C-2');
    expect(host.querySelector('.ant-select')?.textContent).toContain('New customer');
  });

  it('applies the inclusive zero-rated price when a quick-created item is added', async () => {
    customerTaxMocks.treatment = 'EXPORT';
    customerTaxMocks.pricesIncludeTax = true;
    await renderPage('/sales');
    await settle();

    const newInvoice = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('sales.newInvoice')),
    )!;
    act(() => newInvoice.click());
    await settle();

    const itemInput = [...host.querySelectorAll<HTMLInputElement>('.ant-select input')].find((input) =>
      input.getAttribute('aria-label')?.toLowerCase().includes('item'),
    )!;
    act(() => itemInput.focus());
    act(() => itemInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    type(itemInput, 'quick item');
    await settle(450);
    const createAction = document.querySelector<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"]) .grid-select-create-new',
    )!;
    act(() => createAction.click());
    const save = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Save mocked item'),
    )!;
    act(() => save.click());
    await settle(50);

    expect(
      [...host.querySelectorAll<HTMLInputElement>('.ant-input-number-input')].map((input) => input.value),
    ).toContain('100');
  });
});

describe('SalesPage live document locks', () => {
  it('shows a fiscal-period error and clears the Post loading state', async () => {
    liveRefreshMocks.postInvoice.mockRejectedValue(
      new ApiError(409, 'FISCAL_PERIOD_MISSING', 'No fiscal period covers 2026-12-04', { date: '2026-12-04' }),
    );
    await renderPage('/sales?invoiceId=invoice-1');
    await settle();
    const post = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.trim().includes('Post'),
    )!;
    act(() => post.click());
    await settle(50);
    const confirm = [...document.querySelectorAll('.ant-popover:not(.ant-popover-hidden) .ant-btn-primary')].at(-1);
    act(() => confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();

    expect(liveRefreshMocks.postInvoice).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain(
      i18n.t('errors.FISCAL_PERIOD_MISSING', { year: '2026', date: '04/12/2026' }),
    );
    expect(post.classList.contains('ant-btn-loading')).toBe(false);
  });

  it('shows another editor and disables Post and Edit, but not for mine or null', async () => {
    liveRefreshMocks.holder = {
      userName: 'Another editor',
      acquiredAt: '2026-01-02T03:04:00.000Z',
      expiresAt: '2026-01-02T03:06:00.000Z',
      mine: false,
    };
    await renderPage('/sales?invoiceId=invoice-1');
    await settle();
    expect(document.body.textContent).toContain('Being edited now by Another editor');
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.find((button) => button.textContent?.trim() === 'Edit')?.disabled).toBe(true);
    expect(buttons.find((button) => button.textContent?.includes('Post'))?.disabled).toBe(true);

    act(() => root?.unmount());
    root = undefined;
    host.remove();
    document.body.innerHTML = '';

    liveRefreshMocks.holder = {
      userName: 'Current editor',
      acquiredAt: '2026-01-02T03:04:00.000Z',
      expiresAt: '2026-01-02T03:06:00.000Z',
      mine: true,
    };
    await renderPage('/sales?invoiceId=invoice-1');
    await settle();
    expect(document.body.textContent).not.toContain('Being edited now by');
    expect(
      [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Edit')?.disabled,
    ).toBe(false);

    act(() => root?.unmount());
    root = undefined;
    host.remove();
    document.body.innerHTML = '';

    liveRefreshMocks.holder = null;
    await renderPage('/sales?invoiceId=invoice-1');
    await settle();
    expect(document.body.textContent).not.toContain('Being edited now by');
  });

  it('does not poll invoice details while the form screen is open', async () => {
    vi.useFakeTimers();
    await renderPage('/sales?invoiceId=invoice-1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(liveRefreshMocks.getInvoice).toHaveBeenCalledTimes(1);
    const edit = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Edit')!;
    act(() => edit.click());
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    liveRefreshMocks.getInvoice.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(liveRefreshMocks.getInvoice).not.toHaveBeenCalled();
  });
});

describe('SalesPage draft invoice edit', () => {
  it('shows a pencil only for drafts and opens the invoice form', async () => {
    liveRefreshMocks.rows = [
      DRAFT_INVOICE,
      { ...DRAFT_INVOICE, id: 'invoice-posted', invoiceNo: 'SI-POSTED', status: 'POSTED' },
    ];
    await renderPage('/sales');
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
    await settle();
    expect(liveRefreshMocks.acquire).toHaveBeenCalledWith(
      'SALES_INVOICE',
      'invoice-1',
      expect.objectContaining({ headers: expect.any(Object) }),
    );
    expect([...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === '3')).toBe(true);
  });
});

describe('SalesPage draft return edit', () => {
  it('refreshes a cached return before opening the edit form', async () => {
    const staleReturn = { ...DRAFT_RETURN, reason: 'Stale cached reason' };
    const freshReturn = { ...DRAFT_RETURN, reason: 'Fresh server reason' };
    liveRefreshMocks.rows = [staleReturn];
    liveRefreshMocks.getReturn.mockResolvedValueOnce(ok(freshReturn));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['sales-return', staleReturn.id], staleReturn);
    await renderPage('/sales', client);
    const tab = [...host.querySelectorAll<HTMLElement>('.ant-tabs-tab')].find(
      (element) => element.textContent?.trim() === i18n.t('sales.returns'),
    );
    act(() => tab!.querySelector<HTMLElement>('.ant-tabs-tab-btn')!.click());
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('.ant-tabs-tabpane-active button[aria-label="Edit"]')!.click());
    await vi.waitFor(
      () => expect([...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === 'Fresh server reason')).toBe(true),
      { timeout: 5000, interval: 50 },
    );
    expect(liveRefreshMocks.getReturn).toHaveBeenCalledTimes(1);
  });

  it('resaves a pack return using its base quantity', async () => {
    const packReturn = {
      ...DRAFT_RETURN,
      lines: DRAFT_RETURN.lines.map((line) => ({ ...line, qty: '2', qtyBase: '24' })),
    };
    liveRefreshMocks.rows = [packReturn];
    liveRefreshMocks.getReturn.mockResolvedValueOnce(ok(packReturn));
    await renderPage('/sales');
    const tab = [...host.querySelectorAll<HTMLElement>('.ant-tabs-tab')].find(
      (element) => element.textContent?.trim() === i18n.t('sales.returns'),
    );
    act(() => tab!.querySelector<HTMLElement>('.ant-tabs-tab-btn')!.click());
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('.ant-tabs-tabpane-active button[aria-label="Edit"]')!.click());
    await vi.waitFor(() =>
      expect([...host.querySelectorAll<HTMLButtonElement>('button')].some((button) =>
        button.textContent?.includes(i18n.t('common.saveDraft')),
      )).toBe(true),
    );
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.saveDraft')),
    )!;
    act(() => save.click());
    await settle();
    expect(liveRefreshMocks.updateReturn).toHaveBeenCalledWith(
      'return-1',
      expect.objectContaining({ lines: [{ originalLineId: 'sales-line-1', qty: '24' }] }),
    );
  });

  it('shows the pencil only for drafts with return permission and saves through PUT', async () => {
    liveRefreshMocks.rows = [
      DRAFT_RETURN,
      { ...DRAFT_RETURN, id: 'return-posted', status: 'POSTED' },
    ];
    await renderPage('/sales');
    const tab = [...host.querySelectorAll<HTMLElement>('.ant-tabs-tab')].find(
      (element) => element.textContent?.trim() === i18n.t('sales.returns'),
    );
    act(() => tab!.querySelector<HTMLElement>('.ant-tabs-tab-btn')!.click());
    await settle();
    const activePane = host.querySelector<HTMLElement>('.ant-tabs-tabpane-active')!;
    expect(activePane.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);

    act(() => activePane.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
    await vi.waitFor(() =>
      expect([...host.querySelectorAll<HTMLButtonElement>('button')].some((button) =>
        button.textContent?.includes(i18n.t('common.saveDraft')),
      )).toBe(true),
    );
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.saveDraft')),
    )!;
    act(() => save.click());
    await settle();
    expect(liveRefreshMocks.updateReturn).toHaveBeenCalledWith(
      'return-1',
      expect.objectContaining({
        returnDate: '2026-01-01',
        originalInvoiceId: 'invoice-1',
        lines: [{ originalLineId: 'sales-line-1', qty: '1' }],
      }),
    );
  });

  it('hides the pencil when return permission is absent', async () => {
    liveRefreshMocks.canSalesReturn = false;
    liveRefreshMocks.rows = [DRAFT_RETURN];
    await renderPage('/sales');
    const tab = [...host.querySelectorAll<HTMLElement>('.ant-tabs-tab')].find(
      (element) => element.textContent?.trim() === i18n.t('sales.returns'),
    );
    act(() => tab!.querySelector<HTMLElement>('.ant-tabs-tab-btn')!.click());
    await settle();
    expect(host.querySelector('.ant-tabs-tabpane-active button[aria-label="Edit"]')).toBeNull();
  });
});
