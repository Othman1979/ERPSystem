// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= (query: string) =>
  ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }) as MediaQueryList;

const ok = <T,>(data: T) => Promise.resolve({ data, status: 200, headers: new Headers() });
const listKinds = vi.fn();
const createKind = vi.fn();
const updateKind = vi.fn();
const ROWS = [
  { id: null, code: 'JOURNAL', nameAr: 'قيد يومية', nameEn: 'Journal entry', prefix: null, startNumber: null, padding: null, isActive: true, isSystem: true, usedCount: 0 },
  { id: '9', code: 'ADJ', nameAr: 'تسوية', nameEn: 'Adjustment', prefix: 'ADJ', startNumber: 1, padding: 4, isActive: true, isSystem: false, usedCount: 2 },
];

vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  journalControllerListVoucherKinds: (...args: unknown[]) => listKinds(...args),
  journalControllerCreateVoucherKind: (...args: unknown[]) => createKind(...args),
  journalControllerUpdateVoucherKind: (...args: unknown[]) => updateKind(...args),
}));
vi.mock('../../auth/AuthContext', async (original) => ({
  ...(await original<typeof import('../../auth/AuthContext')>()),
  useAuth: () => ({ can: () => true }),
}));

const { JournalVoucherKindsTab } = await import('./JournalVoucherKindsTab');
let root: Root | undefined;
let host: HTMLDivElement;
let client: QueryClient;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  listKinds.mockReset().mockImplementation(() => ok(ROWS));
  createKind.mockReset().mockImplementation(() => ok({}));
  updateKind.mockReset().mockImplementation(() => ok({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
  client.clear();
});

const settle = (ms = 350) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function render() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(
    <QueryClientProvider client={client}>
      <AntApp><MemoryRouter><JournalVoucherKindsTab /></MemoryRouter></AntApp>
    </QueryClientProvider>,
  ));
  await settle();
}

describe('JournalVoucherKindsTab', () => {
  it('lists virtual system and custom kinds and creates a custom kind', async () => {
    await render();
    expect(host.textContent).toContain('Journal entry');
    expect(host.textContent).toContain('Adjustment');
    expect(host.textContent).toContain('System');
    const add = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Add voucher type');
    expect(add).toBeDefined();
    act(() => add!.click());
    await settle();
    const inputs = document.body.querySelectorAll<HTMLInputElement>('input');
    const setValue = (index: number, value: string) => {
      const input = inputs[index]!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      act(() => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    setValue(0, 'ADJ2');
    setValue(1, 'تسوية جديدة');
    setValue(2, 'New adjustment');
    setValue(3, 'A2');
    setValue(4, '1');
    setValue(5, '4');
    const save = [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'OK');
    act(() => save?.click());
    await settle();
    expect(createKind).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ADJ2',
      nameAr: 'تسوية جديدة',
      prefix: 'A2',
      startNumber: 1,
      padding: 4,
    }));
  });
});
