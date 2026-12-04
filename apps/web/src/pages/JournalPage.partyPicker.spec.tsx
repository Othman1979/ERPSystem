// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { Modal } from 'antd';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@erp/api-client';
import { openSelect } from '../components/GridSelect';
import i18n from '../i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no matchMedia; antd's responsive hooks ask for it.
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

const createDraft = vi.fn();
const updateDraft = vi.fn();
const canManage = vi.hoisted(() => ({ value: true }));
const canPost = vi.hoisted(() => ({ value: true }));
const postEntry = vi.fn();
const listMappings = vi.fn();
const listJournal = vi.fn();
const createAccount = vi.fn();
const breakpoint = vi.hoisted(() => ({ md: false }));
const costCentersEnabled = vi.hoisted(() => ({ value: false }));
const lockAcquire = vi.hoisted(() => vi.fn());
const lockForceRelease = vi.hoisted(() => vi.fn());
const lockStatus = vi.hoisted(() => ({
  value: null as null | { userName: string; acquiredAt: string; expiresAt: string; mine: boolean },
}));
const listEntries = vi.hoisted(() => ({ value: [] as Record<string, unknown>[] }));
const entryDetail = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
const ok = <T,>(data: T) => Promise.resolve({ data, status: 200, headers: new Headers() });

const account = (id: string, code: string, flags: { isControl?: boolean; controlType?: string | null } = {}) => ({
  id,
  tenantId: '1',
  companyId: '1',
  code,
  nameAr: `acc${code}`,
  nameEn: `acc${code}`,
  parentId: null,
  level: 2,
  accountType: 'ASSET',
  normalBalance: 'DEBIT',
  isPostable: true,
  isControl: flags.isControl ?? false,
  controlType: flags.controlType ?? null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  createdBy: null,
  updatedBy: null,
});
const ACCOUNTS = [
  account('11', '1101', { controlType: 'CASH' }),
  account('13', '1103', { isControl: true, controlType: 'CUSTOMERS' }),
  account('21', '2101', { isControl: true, controlType: 'SUPPLIERS' }),
  account('41', '4101'),
  { ...account('42', '4201'), accountType: 'REVENUE', normalBalance: 'CREDIT' },
  account('19', '1109'), // plain flags: a legacy chart maps it as CUSTOMERS_CONTROL in one test
];
const CUSTOMER = { id: '7', code: 'C-7', nameAr: 'cust7', nameEn: 'cust7', partyType: 'CUSTOMER', isActive: true };
const NEW_ACCOUNT = { ...account('60', '6100'), nameAr: 'new-account', nameEn: 'New account' };

vi.mock('antd', async (importOriginal) => {
  const antd = await importOriginal<typeof import('antd')>();
  return {
    ...antd,
    Grid: { ...antd.Grid, useBreakpoint: () => ({ md: breakpoint.md }) },
  };
});
vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  accountingControllerListAccounts: () =>
    ok(createAccount.mock.calls.length ? [...ACCOUNTS, NEW_ACCOUNT] : ACCOUNTS),
  accountingControllerCreateAccount: (...args: unknown[]) => createAccount(...args),
  accountingControllerListMappings: () => listMappings(),
  journalControllerList: (...args: unknown[]) => {
    listJournal(...args);
    return ok({ items: listEntries.value, total: listEntries.value.length, page: 1, pageSize: 25 });
  },
  journalControllerListVoucherKinds: () => ok([
    { id: null, code: 'JOURNAL', nameAr: 'قيد يومية', nameEn: 'Journal entry', isSystem: true, isActive: true },
    { id: '77', code: 'ADJ', nameAr: 'تسوية', nameEn: 'Adjustment', isSystem: false, isActive: true },
    { id: '78', code: 'OLD', nameAr: 'قديم', nameEn: 'Inactive kind', isSystem: false, isActive: false },
  ]),
  journalControllerGet: () => ok(entryDetail.value),
  documentLocksControllerAcquire: (...args: unknown[]) => lockAcquire(...args),
  documentLocksControllerForceRelease: (...args: unknown[]) => lockForceRelease(...args),
  documentLocksControllerStatus: () => ok({ holder: lockStatus.value }),
  costCentersControllerList: () =>
    ok([{ id: 'cc-1', code: 'CC-1', nameAr: 'Centre', nameEn: 'Centre', isActive: true, isPostable: true }]),
  partiesControllerList: (params: { partyType?: string }) =>
    ok({ items: params.partyType === 'CUSTOMER' ? [CUSTOMER] : [], total: 0, page: 1, pageSize: 20 }),
  partiesControllerGet: () => ok(CUSTOMER),
  journalControllerCreateDraft: (...args: unknown[]) => createDraft(...args),
  journalControllerUpdateDraft: (...args: unknown[]) => updateDraft(...args),
  journalControllerPost: (...args: unknown[]) => postEntry(...args),
  // The page asks whether cost centres are on (ADR-024 §1): off here, no real request.
  companyControllerGet: () => ok({ costCentersEnabled: costCentersEnabled.value }),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    can: (permission: string) => permission === 'journal.post' ? canPost.value : canManage.value,
    me: { user: { id: 'user-a' }, currentTenant: { tenantId: 'tenant-a' } },
    companyId: 'company-a',
  }),
}));
const { JournalPage } = await import('./JournalPage');

let root: Root | undefined;
let host: HTMLDivElement;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  localStorage.clear();
  breakpoint.md = true;
  costCentersEnabled.value = false;
  listEntries.value = [];
  entryDetail.value = null;
  lockAcquire.mockReset().mockResolvedValue({});
  lockForceRelease.mockReset().mockResolvedValue(ok({ released: true }));
  lockStatus.value = null;
  createAccount.mockReset();
  createAccount.mockImplementation(() => ok(NEW_ACCOUNT));
  createDraft.mockReset();
  createDraft.mockReturnValue(new Promise(() => {})); // the save itself is not under test
  updateDraft.mockReset().mockResolvedValue(ok({ id: 'entry-draft' }));
  canManage.value = true;
  canPost.value = true;
  postEntry.mockReset().mockResolvedValue(ok({}));
  listMappings.mockReset();
  listMappings.mockImplementation(() => ok([]));
  listJournal.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
});

const settle = (ms = 400) => act(() => new Promise((r) => setTimeout(r, ms)));

async function openNewEntry() {
  await openPage('/journal?new=1');
}

async function openPage(path: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <AntApp>
          {/* ?new=1 opens the new-entry form directly (useNewFromUrl). */}
          <MemoryRouter initialEntries={[path]}>
            <JournalPage />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const label = (column: string, row: number) => i18n.t('ui.cellLabel', { column: i18n.t(column), line: row + 1 });
const field = (column: string, row: number) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${label(column, row)}"]`);

/** Opens a grid select and clicks the option whose text contains `text`. */
async function pick(input: HTMLInputElement, text: string) {
  act(() => input.focus());
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  await settle(50);
  // The open list: earlier lists stay in the document, hidden or still leaving (antd gives
  // every select the same id under test, so aria-controls cannot tell them apart).
  const open = document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"])');
  expect(open).toHaveLength(1);
  const option = [...open[0].querySelectorAll<HTMLElement>('.ant-select-item-option')].find((o) =>
    o.textContent?.includes(text),
  );
  if (!option) throw new Error(`no option "${text}"`);
  act(() => option.click());
  await settle(50);
}

/** Types into an antd InputNumber (React reads the native value setter). */
function type(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function clickSave() {
  const save = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(i18n.t('journal.saveDraft')),
  );
  if (!save) throw new Error('no save button');
  act(() => save.click());
}

describe('JournalPage: party picker on control-account lines (D-2)', () => {
  it('shows the picker only on customers / suppliers lines', async () => {
    await openNewEntry();
    await pick(field('journal.account', 0)!, '1103');
    await pick(field('journal.account', 1)!, '1101');
    expect(field('journal.party', 0)).not.toBeNull();
    expect(field('journal.party', 0)!.closest('.ant-select')?.textContent).toContain(i18n.t('journal.pickCustomer'));
    expect(field('journal.party', 1)).toBeNull();

    // Another kind of control account asks for the other side; a plain account drops the picker.
    await pick(field('journal.account', 1)!, '2101');
    expect(field('journal.party', 1)!.closest('.ant-select')?.textContent).toContain(i18n.t('journal.pickSupplier'));
    await pick(field('journal.account', 1)!, '4101');
    expect(field('journal.party', 1)).toBeNull();
  });

  it('blocks saving a customers line without a customer and marks the cell; saves once one is picked', async () => {
    await openNewEntry();
    await pick(field('journal.account', 0)!, '1103');
    type(field('journal.debit', 0)!, '100');
    await pick(field('journal.account', 1)!, '4101');
    type(field('journal.credit', 1)!, '100');

    clickSave();
    await settle(50);
    expect(createDraft).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(i18n.t('journal.partyRequiredCustomer', { line: 1 }));
    const partyCell = field('journal.party', 0)!.closest('td')!;
    expect(partyCell.classList.contains('cell-missing')).toBe(true);
    expect(field('journal.party', 0)!.getAttribute('aria-invalid')).toBe('true');

    await pick(field('journal.party', 0)!, 'C-7');
    expect(partyCell.classList.contains('cell-missing')).toBe(false);
    clickSave();
    await settle(50);
    expect(createDraft).toHaveBeenCalledTimes(1);
    const body = createDraft.mock.calls[0][0] as { lines: Record<string, unknown>[] };
    expect(body.lines).toEqual([
      expect.objectContaining({ accountId: '13', debit: '100', partyType: 'CUSTOMER', partyId: '7' }),
      expect.not.objectContaining({ partyId: expect.anything() }),
    ]);
  });

  it('blocks a line with both debit and credit before it becomes a draft that cannot post', async () => {
    await openNewEntry();
    await pick(field('journal.account', 0)!, '1101');
    type(field('journal.debit', 0)!, '5');
    type(field('journal.credit', 0)!, '5');
    await pick(field('journal.account', 1)!, '4101');
    type(field('journal.credit', 1)!, '5');

    clickSave();
    await settle(50);
    expect(createDraft).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(i18n.t('journal.oneSide', { line: 1 }));
  });
});

describe('JournalPage custom voucher kinds', () => {
  it('offers active custom kinds and sends the selected kind with a new journal draft', async () => {
    await openNewEntry();
    const voucherType = host.querySelector<HTMLInputElement>('.doc-fields .ant-select input');
    expect(voucherType).not.toBeNull();
    await pick(voucherType!, 'Adjustment');
    expect(document.body.textContent).not.toContain('Inactive kind');
    await pick(field('journal.account', 0)!, '1101');
    type(field('journal.debit', 0)!, '10');
    await pick(field('journal.account', 1)!, '4101');
    type(field('journal.credit', 1)!, '10');
    clickSave();
    await settle(50);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(createDraft.mock.calls[0][0]).toMatchObject({ voucherType: 'JOURNAL', voucherKindId: '77' });
  });
});

describe('JournalPage posting errors', () => {
  it('interpolates fiscal-period details returned by a failed post', async () => {
    const draft = {
      id: 'entry-missing-period',
      entryNo: 'JV-DRAFT',
      entryDate: '2026-12-04',
      description: 'Missing period',
      status: 'DRAFT',
      voucherType: 'JOURNAL',
      sourceType: 'MANUAL_JOURNAL',
      totalDebit: '10.000',
      totalCredit: '10.000',
      reversals: [],
      reversalOf: null,
      lines: [],
    };
    listEntries.value = [draft];
    entryDetail.value = draft;
    postEntry.mockRejectedValue(
      new ApiError(409, 'FISCAL_PERIOD_MISSING', 'No fiscal period covers 2026-12-04', {
        date: '2026-12-04',
      }),
    );
    await openPage('/journal');

    const row = [...host.querySelectorAll('tr')].find((item) => item.textContent?.includes('JV-DRAFT'));
    expect(row).toBeDefined();
    act(() => row!.click());
    await settle(100);

    const post = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.post')),
    );
    expect(post).toBeDefined();
    act(() => post!.click());
    await settle(50);
    const confirm = document.body.querySelector<HTMLElement>('.ant-popconfirm .ant-btn-primary');
    expect(confirm).not.toBeNull();
    act(() => confirm!.click());
    await settle(100);

    expect(postEntry).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain(
      'Fiscal year 2026 is not defined for the document date 04/12/2026. Create it from Accounting → Fiscal years',
    );
    expect(document.body.textContent).not.toContain('{{year}}');
    expect(document.body.textContent).not.toContain('{{date}}');
  });
});

describe('JournalPage entry quick-create and local draft', () => {
  it('creates an account from the line picker and places it on that line', async () => {
    await openNewEntry();
    const input = field('journal.account', 0)!;
    act(() => input.focus());
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    type(input, 'new account');
    await settle(50);
    const action = document.querySelector<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"]) .grid-select-create-new',
    )!;
    act(() => action.click());
    const dialog = document.querySelector<HTMLElement>('.ant-modal')!;
    const codeLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.code')),
    )!;
    type(codeLabel.closest('.ant-form-item')!.querySelector('input')!, '6100');
    const nameLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.nameAr')),
    )!;
    expect(nameLabel.closest('.ant-form-item')!.querySelector('input')!.value).toBe('new account');
    const typeLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.type')),
    )!;
    const typeSelect = typeLabel.closest('.ant-form-item')!.querySelector<HTMLElement>('.ant-select-selector')!;
    act(() => typeSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await settle(50);
    const asset = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find((option) =>
      option.textContent?.includes(i18n.t('accounts.types.ASSET')),
    )!;
    act(() => asset.click());
    await settle(50);
    const save = [...dialog.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    )!;
    act(() => save.click());
    await settle(50);
    expect(createAccount).toHaveBeenCalledTimes(1);
    expect(createAccount.mock.calls[0][0]).toEqual(
      expect.objectContaining({ code: '6100', nameAr: 'new account' }),
    );
    expect(field('journal.account', 0)?.closest('.ant-select')?.textContent).toContain('6100');
  });

  it('clears a cost centre when quick-creating a balance-sheet account on an income line', async () => {
    costCentersEnabled.value = true;
    await openNewEntry();
    await pick(field('journal.account', 0)!, '4201');
    type(field('journal.debit', 0)!, '100');
    await pick(field('costCenters.column', 0)!, 'CC-1');
    await pick(field('journal.account', 1)!, '1101');
    type(field('journal.credit', 1)!, '100');

    const input = field('journal.account', 0)!;
    act(() => input.focus());
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    type(input, 'new account');
    await settle(50);
    const action = document.querySelector<HTMLElement>(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"]) .grid-select-create-new',
    )!;
    act(() => action.click());

    const dialog = document.querySelector<HTMLElement>('.ant-modal')!;
    const codeLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.code')),
    )!;
    type(codeLabel.closest('.ant-form-item')!.querySelector('input')!, '6100');
    const nameLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.nameAr')),
    )!;
    expect(nameLabel.closest('.ant-form-item')!.querySelector<HTMLInputElement>('input')!.value).toBe('new account');
    const typeLabel = [...dialog.querySelectorAll('label')].find((item) =>
      item.textContent?.includes(i18n.t('accounts.type')),
    )!;
    const typeSelect = typeLabel.closest('.ant-form-item')!.querySelector<HTMLElement>('.ant-select-selector')!;
    act(() => typeSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await settle(50);
    const asset = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find((option) =>
      option.textContent?.includes(i18n.t('accounts.types.ASSET')),
    )!;
    act(() => asset.click());
    await settle(50);
    const save = [...dialog.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('common.save')),
    )!;
    act(() => save.click());
    await settle(50);

    expect(field('costCenters.column', 0)).toBeNull();
    clickSave();
    await settle(50);
    expect(createDraft).toHaveBeenCalledTimes(1);
    const body = createDraft.mock.calls[0][0] as { lines: Record<string, unknown>[] };
    expect(body.lines[0]).not.toHaveProperty('costCenterId');
  });

  it('restores entered lines after unmount and remount', async () => {
    await openNewEntry();
    await pick(field('journal.account', 0)!, '1101');
    type(field('journal.debit', 0)!, '11');
    await settle(600);
    expect(localStorage.length).toBe(1);

    act(() => root!.unmount());
    root = undefined;
    host.remove();
    document.body.innerHTML = '';
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation((options) => {
      options.onOk?.();
      return { destroy: vi.fn() } as unknown as ReturnType<typeof Modal.confirm>;
    });
    await openNewEntry();

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('There is an unsaved entry from') }),
    );
    confirm.mockRestore();
    await settle(100);
    expect(field('journal.account', 0)?.closest('.ant-select')?.textContent).toContain('1101');
    expect(field('journal.debit', 0)?.value).toBe('11');
  });

  it('shows a required-reason unpost modal and no posted-entry pencil', async () => {
    const lockedEntry = {
      id: 'entry-locked',
      entryNo: 'JV-LOCKED',
      entryDate: '2031-01-01T00:00:00.000Z',
      description: 'Locked entry',
      status: 'POSTED',
      voucherType: 'JOURNAL',
      sourceType: 'MANUAL_JOURNAL',
      totalDebit: '10.000',
      totalCredit: '10.000',
      reversals: [],
      reversalOf: null,
      lines: [
        {
          id: 'line-1',
          accountId: '11',
          account: ACCOUNTS[0],
          debit: '10.000',
          credit: '0.000',
          description: null,
          partyType: null,
          partyId: null,
          costCenterId: null,
        },
        {
          id: 'line-2',
          accountId: '41',
          account: ACCOUNTS[3],
          debit: '0.000',
          credit: '10.000',
          description: null,
          partyType: null,
          partyId: null,
          costCenterId: null,
        },
      ],
    };
    listEntries.value = [lockedEntry];
    entryDetail.value = lockedEntry;
    await openPage('/journal');

    const row = [...host.querySelectorAll('tr')].find((item) => item.textContent?.includes('JV-LOCKED'));
    expect(row).toBeDefined();
    act(() => row!.click());
    await settle(100);
    const unpost = [...host.querySelectorAll('button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.unpost')),
    );
    expect(unpost).toBeDefined();
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(0);
    act(() => unpost!.click());
    await settle(100);

    expect(document.querySelector('textarea[placeholder]')).toBeDefined();
    const confirm = [...document.querySelectorAll('.ant-modal-footer button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.unpost')),
    );
    expect((confirm as HTMLButtonElement | undefined)?.disabled).toBe(true);
  });
});

describe('JournalPage: saving waits for the account mappings', () => {
  const saveButton = () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(i18n.t('journal.saveDraft')))!;

  it('keeps save disabled, with a hint, while the mappings load', async () => {
    listMappings.mockImplementation(() => new Promise(() => {}));
    await openNewEntry();
    expect(saveButton().disabled).toBe(true);
    expect(host.textContent).toContain(i18n.t('journal.rulesLoading'));
  });

  it('shows the failure with a retry, then applies the legacy mapping once loaded', async () => {
    listMappings.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    listMappings.mockImplementation(() => ok([{ mappingKey: 'CUSTOMERS_CONTROL', accountId: '19', account: null }]));
    await openNewEntry();
    expect(saveButton().disabled).toBe(true);
    expect(host.textContent).toContain(i18n.t('journal.rulesFailed'));

    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(i18n.t('common.retry')))!;
    act(() => retry.click());
    await settle();
    expect(saveButton().disabled).toBe(false);
    expect(host.textContent).not.toContain(i18n.t('journal.rulesFailed'));

    // The mapped account now asks for a customer, and saving without one is blocked.
    await pick(field('journal.account', 0)!, '1109');
    expect(field('journal.party', 0)!.closest('.ant-select')?.textContent).toContain(i18n.t('journal.pickCustomer'));
    type(field('journal.debit', 0)!, '10');
    await pick(field('journal.account', 1)!, '4101');
    type(field('journal.credit', 1)!, '10');
    clickSave();
    await settle(50);
    expect(createDraft).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(i18n.t('journal.partyRequiredCustomer', { line: 1 }));
  });
});

describe('JournalPage mobile list', () => {
  it('renders journal rows as cards below md', async () => {
    breakpoint.md = false;
    listEntries.value = [
      {
        id: 'entry-mobile',
        entryNo: 'JE-MOBILE',
        entryDate: '2026-01-01',
        description: 'Mobile entry',
        voucherType: 'JOURNAL',
        status: 'POSTED',
        totalDebit: '10.000',
        reversals: [],
      },
    ];
    await openPage('/journal');
    const card = host.querySelector('.responsive-table-card');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('JE-MOBILE');
    expect(card?.textContent).toContain('Mobile entry');
  });
});

describe('JournalPage voucher-type filters', () => {
  async function selectVoucherFilter(label: string) {
    const filter = [...host.querySelectorAll<HTMLElement>('.ant-select')].find((select) =>
      select.querySelector('.ant-select-selection-placeholder')?.textContent?.trim() === i18n.t('journal.voucherType'),
    );
    const selector = filter?.querySelector<HTMLElement>('.ant-select-selector');
    if (!selector) throw new Error('no voucher-type filter');
    act(() => selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await settle(50);
    const open = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden):not([class*="-leave"])');
    const option = [...(open?.querySelectorAll<HTMLElement>('.ant-select-item-option') ?? [])]
      .find((item) => item.textContent?.includes(label));
    expect(option).toBeDefined();
    act(() => option!.click());
    await settle(50);
  }

  it('sends a system voucher type without a custom kind id', async () => {
    await openPage('/journal');
    listJournal.mockClear();
    await selectVoucherFilter(i18n.t('journal.typeJournal'));

    const params = listJournal.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(params.voucherType).toBe('JOURNAL');
    expect(params.voucherKindId).toBeUndefined();
  });

  it('sends a custom voucher kind id without a system type', async () => {
    await openPage('/journal');
    listJournal.mockClear();
    await selectVoucherFilter('Adjustment');

    const params = listJournal.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(params.voucherKindId).toBe('77');
    expect(params.voucherType).toBeUndefined();
  });

  it('includes inactive kinds in the filter with an inactive label', async () => {
    await openPage('/journal');
    listJournal.mockClear();
    await selectVoucherFilter(`Inactive kind (${i18n.t('journal.voucherKinds.inactive')})`);

    const params = listJournal.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(params.voucherKindId).toBe('78');
  });
});

describe('JournalPage draft edit', () => {
  const draftEntry = {
    id: 'entry-draft',
    entryNo: null,
    entryDate: '2031-01-01T00:00:00.000Z',
    description: 'Draft entry',
    status: 'DRAFT',
    voucherType: 'JOURNAL',
    sourceType: 'MANUAL_JOURNAL',
    totalDebit: '10.000',
    totalCredit: '10.000',
    reversals: [],
    reversalOf: null,
    lines: [
      {
        id: 'line-1',
        accountId: '11',
        account: ACCOUNTS[0],
        debit: '10.000',
        credit: '0.000',
        description: null,
        partyType: null,
        partyId: null,
        costCenterId: null,
      },
      {
        id: 'line-2',
        accountId: '41',
        account: ACCOUNTS[3],
        debit: '0.000',
        credit: '10.000',
        description: null,
        partyType: null,
        partyId: null,
        costCenterId: null,
      },
    ],
  };

  it('shows edit only on drafts and only with journal permission', async () => {
    listEntries.value = [
      { ...draftEntry },
      { ...draftEntry, id: 'entry-posted', entryNo: 'JV-POSTED', status: 'POSTED' },
    ];
    canManage.value = false;
    await openPage('/journal');
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(0);

    act(() => root?.unmount());
    root = undefined;
    host.remove();
    canManage.value = true;
    await openPage('/journal');
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(1);
  });

  it('hides draft edit when journal posting permission is missing', async () => {
    listEntries.value = [draftEntry];
    canManage.value = true;
    canPost.value = false;
    await openPage('/journal');
    expect(host.querySelectorAll('button[aria-label="Edit"]')).toHaveLength(0);
  });

  it('opens the prefilled editor and saves the draft with its document-lock header', async () => {
    const customDraft = {
      ...draftEntry,
      voucherKind: { id: '77', code: 'ADJ', nameAr: 'تسوية', nameEn: 'Adjustment' },
    };
    listEntries.value = [customDraft];
    entryDetail.value = customDraft;
    lockAcquire.mockResolvedValue(ok({}));
    await openPage('/journal');
    const edit = host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    expect(edit).not.toBeNull();
    act(() => edit!.click());
    await settle(100);

    expect(
      [...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === 'Draft entry'),
    ).toBe(true);
    const voucherType = host.querySelector<HTMLInputElement>('.doc-field[data-field="voucherType"] input');
    expect(voucherType).not.toBeNull();
    const voucherTypeSelect = voucherType!.closest<HTMLElement>('.ant-select');
    expect(voucherTypeSelect).not.toBeNull();
    expect(voucherTypeSelect!.classList.contains('ant-select-disabled')).toBe(false);
    act(() => openSelect(voucherTypeSelect!));
    await settle(50);
    const dropdown = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
    const payment = [...(dropdown?.querySelectorAll<HTMLElement>('.ant-select-item-option') ?? [])].find((option) =>
      option.textContent?.includes('Payment'),
    );
    expect(payment).toBeDefined();
    act(() => payment!.click());
    await settle(50);
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.saveDraft')),
    );
    expect(save).toBeDefined();
    act(() => save!.click());
    await settle(100);

    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft.mock.calls[0][0]).toBe('entry-draft');
    expect(updateDraft.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        entryDate: '2031-01-01',
        description: 'Draft entry',
        voucherType: 'PAYMENT_VOUCHER',
        voucherKindId: null,
      }),
    );
    expect(updateDraft.mock.calls[0][2]).toEqual({
      headers: expect.objectContaining({ 'X-Edit-Lock': expect.any(String) }),
    });
  });

  it('does not resend an unchanged inactive voucher kind when editing a draft', async () => {
    const inactiveDraft = {
      ...draftEntry,
      voucherKind: { id: '78', code: 'OLD', nameAr: 'قديم', nameEn: 'Inactive kind' },
    };
    listEntries.value = [inactiveDraft];
    entryDetail.value = inactiveDraft;
    await openPage('/journal');
    const edit = host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    expect(edit).not.toBeNull();
    act(() => edit!.click());
    await settle(100);
    const voucherType = host.querySelector<HTMLInputElement>('.doc-fields .ant-select input');
    expect(voucherType).not.toBeNull();
    act(() => voucherType!.focus());
    act(() => voucherType!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    await settle(50);
    const dropdown = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
    const inactiveOption = [...(dropdown?.querySelectorAll<HTMLElement>('.ant-select-item-option') ?? [])]
      .find((option) => option.textContent?.includes('Inactive kind'));
    expect(inactiveOption).toBeDefined();
    expect(inactiveOption?.classList.contains('ant-select-item-option-disabled')).toBe(true);
    act(() => voucherType!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle(50);

    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.saveDraft')),
    );
    expect(save).toBeDefined();
    act(() => save!.click());
    await settle(100);

    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft.mock.calls[0][1]).not.toHaveProperty('voucherKindId');
  });

  it('refreshes the draft after acquiring its lock before enabling save', async () => {
    listEntries.value = [draftEntry];
    entryDetail.value = { ...draftEntry, description: 'Cached description' };
    await openPage('/journal');
    const row = [...host.querySelectorAll('tr')].find((candidate) => candidate.textContent?.includes('Draft entry'));
    expect(row).toBeDefined();
    act(() => row!.click());
    await settle();
    entryDetail.value = { ...draftEntry, description: 'Fresh description' };
    const edit = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === i18n.t('common.edit'),
    );
    expect(edit).toBeDefined();
    act(() => edit!.click());
    await settle(100);
    expect([...host.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === 'Fresh description')).toBe(true);
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes(i18n.t('journal.saveDraft')),
    );
    expect(save?.disabled).toBe(false);
  });
});
