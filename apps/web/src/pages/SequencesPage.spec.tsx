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

vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  codeSequencesControllerList: async () => ({
    data: [{
      entityType: 'CUSTOMER',
      prefix: 'CUS-',
      nextNumber: 1,
      padding: 3,
      preview: 'CUS-001',
      highestUsed: 0,
    }],
  }),
  codeSequencesControllerUpdate: async () => ({ data: {} }),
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

beforeAll(async () => {
  await i18n.changeLanguage('en');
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
});
