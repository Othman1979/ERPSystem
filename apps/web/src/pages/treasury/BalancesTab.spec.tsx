// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { BalancesTab } from './BalancesTab';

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
  treasuryControllerCashBalances: () =>
    Promise.resolve({
      data: {
        rows: [
          {
            kind: 'CASH_BOX',
            id: 'cash-1',
            name: 'Main cash box',
            account: { id: 'account-1', code: '1101', nameAr: 'الصندوق', nameEn: 'Cash' },
            balance: '100.000',
          },
        ],
        total: '100.000',
      },
    }),
}));

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = undefined;
  host = undefined;
});

describe('Treasury balances', () => {
  it('does not show an account-statement shortcut', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <AntApp>
            <BalancesTab />
          </AntApp>
        </QueryClientProvider>,
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).not.toContain(i18n.t('reports.accountStatement'));
  });
});
