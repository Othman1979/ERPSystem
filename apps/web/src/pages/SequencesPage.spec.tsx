// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';

const api = vi.hoisted(() => ({
  listCodes: vi.fn(),
  updateCodes: vi.fn(),
}));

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

vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  codeSequencesControllerList: (...args: unknown[]) => api.listCodes(...args),
  codeSequencesControllerUpdate: (...args: unknown[]) => api.updateCodes(...args),
  fiscalControllerListYears: async () => ({ data: [{ id: 'year-1', code: '2050' }] }),
  fiscalControllerListSequences: async () => ({
    data: [{ id: 'sequence-1', documentType: 'SALES_INVOICE', prefix: 'SI', nextNumber: 1, padding: 6 }],
  }),
  fiscalControllerUpdateSequence: async () => ({ data: {} }),
}));

const { SequencesPage } = await import('./SequencesPage');
let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function renderPage() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AntApp>
          <SequencesPage />
        </AntApp>
      </QueryClientProvider>,
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
}

async function until(check: () => void) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      check();
      return;
    } catch {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
  }
  check();
}

const defaultCodeRows = [{
  entityType: 'CUSTOMER',
  prefix: 'CUS-',
  nextNumber: 1,
  padding: 3,
  preview: 'CUS-001',
  highestUsed: 0,
}];

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  api.listCodes.mockResolvedValue({ data: defaultCodeRows });
  api.updateCodes.mockResolvedValue({ data: {} });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('SequencesPage', () => {
  it('shows master-data codes and document sequences for the selected fiscal year', async () => {
    await renderPage();
    await until(() => {
      expect(host?.textContent).toContain('Master-data codes');
      expect(host?.textContent).toContain('Customer');
      expect(host?.textContent).toContain('CUS-001');
      expect(host?.textContent).toContain('Document numbers');
      expect(host?.textContent).toContain('2050');
      expect(host?.textContent).toContain('Sales invoice');
      expect(host?.textContent).toContain('SI000001');
    });
  });

  it('keeps unsaved row edits when another sequence is saved and refetched', async () => {
    const initialRows = [
      ...defaultCodeRows,
      { entityType: 'SUPPLIER', prefix: 'SUP-', nextNumber: 1, padding: 3, preview: 'SUP-001', highestUsed: 0 },
    ];
    let savedRows = initialRows;
    api.listCodes.mockImplementation(async () => ({
      data: savedRows.map((row) => ({ ...row })),
    }));
    api.updateCodes.mockImplementation(async (entityType: string, values: Partial<{ prefix: string; nextNumber: number; padding: number }>) => {
      savedRows = savedRows.map((row) => row.entityType === entityType ? { ...row, ...values } : row);
      return { data: {} };
    });

    await renderPage();
    const rowFor = (label: string) => [...host!.querySelectorAll<HTMLTableRowElement>('.ant-table-row')]
      .find((row) => row.textContent?.includes(label));
    const customerRow = rowFor('Customer');
    const supplierRow = rowFor('Supplier');
    const customerPrefix = customerRow?.querySelector<HTMLInputElement>('input.ant-input');
    const supplierPrefix = supplierRow?.querySelector<HTMLInputElement>('input.ant-input');
    if (!customerRow || !supplierRow || !customerPrefix || !supplierPrefix) {
      throw new Error('Missing code-sequence rows');
    }

    setInputValue(customerPrefix, 'CUST-');
    setInputValue(supplierPrefix, 'VEND-');
    act(() => customerRow.querySelector<HTMLButtonElement>('button.ant-btn-primary')!.click());

    await until(() => expect(api.listCodes).toHaveBeenCalledTimes(2));
    await until(() => expect(rowFor('Supplier')?.querySelector<HTMLInputElement>('input.ant-input')?.value).toBe('VEND-'));
  });

  it('sends only padding when a row padding is changed', async () => {
    await renderPage();
    const customerRow = [...host!.querySelectorAll<HTMLTableRowElement>('.ant-table-row')]
      .find((row) => row.textContent?.includes('Customer'));
    const paddingInput = [...(customerRow?.querySelectorAll<HTMLInputElement>('.ant-input-number-input') ?? [])].at(-1);
    const saveButton = customerRow?.querySelector<HTMLButtonElement>('button.ant-btn-primary');
    if (!customerRow || !paddingInput || !saveButton) throw new Error('Missing customer sequence row controls');

    setInputValue(paddingInput, '4');
    act(() => saveButton.click());

    await until(() => expect(api.updateCodes).toHaveBeenCalledWith('CUSTOMER', { padding: 4 }));
  });
});

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
