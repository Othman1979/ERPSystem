import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { TenantDrawer } from './PlatformAdminPage';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  plans: vi.fn(),
  approve: vi.fn(),
  updateModules: vi.fn(),
  reject: vi.fn(),
}));

vi.mock('@erp/api-client', () => ({
  ApiError: class extends Error {
    code = 'INTERNAL';
  },
  adminControllerApprove: api.approve,
  adminControllerCreateSubscription: vi.fn(),
  adminControllerExtendTrial: vi.fn(),
  adminControllerGet: api.get,
  adminControllerList: api.list,
  adminControllerReject: api.reject,
  adminControllerUpdateStatus: vi.fn(),
  adminControllerUpdateModules: api.updateModules,
  adminErrorsControllerGet: vi.fn(),
  adminErrorsControllerList: vi.fn(),
  adminErrorsControllerReopen: vi.fn(),
  adminErrorsControllerResolve: vi.fn(),
  adminPlansControllerList: api.plans,
  adminPlansControllerUpdate: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function renderTenant(status: string) {
  api.get.mockResolvedValue({
    data: { id: '1', name: 'Pending Company', status, plan: null, trialEndsAt: null, statusChangedAt: null, members: 1, branches: 1, databaseState: null, modules: ['INVENTORY', 'TRADE', 'PAYROLL'], subscriptions: [] },
  });
  api.plans.mockResolvedValue({ data: [] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <AntApp>
            <TenantDrawer id="1" onClose={() => undefined} />
          </AntApp>
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(document.body.textContent).toContain('Pending Company');
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.get.mockReset();
  api.plans.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('platform signup approval actions', () => {
  it('shows approve and reject only for a pending tenant', async () => {
    await renderTenant('PENDING_APPROVAL');
    expect(document.body.textContent).toContain('Approve');
    expect(document.body.textContent).toContain('Reject');
    expect(document.body.textContent).not.toContain('Extend trial');
    expect(document.body.textContent).not.toContain('Change status');
  });

  it('does not show approval actions for an active tenant', async () => {
    await renderTenant('ACTIVE');
    expect(document.body.textContent).not.toContain('Approve');
    expect(document.body.textContent).not.toContain('Reject');
  });

  it('lets the platform admin choose modules in the approval dialog with accounting locked on', async () => {
    await renderTenant('PENDING_APPROVAL');
    const approve = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Approve'));
    expect(approve).toBeTruthy();
    await act(async () => approve!.click());

    expect(document.body.textContent).toContain('Accounting is always enabled');
    const inventory = [...document.querySelectorAll('label')].find((label) => label.textContent?.includes('Inventory'));
    const accounting = [...document.querySelectorAll('label')].find((label) => label.textContent?.includes('Accounting is always enabled'));
    expect(inventory?.querySelector('input')?.checked).toBe(true);
    expect(inventory?.querySelector('input')?.disabled).toBe(true);
    expect(accounting?.querySelector('input')?.checked).toBe(true);
    expect(accounting?.querySelector('input')?.disabled).toBe(true);
  });
});
