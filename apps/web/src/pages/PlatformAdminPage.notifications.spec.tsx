// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@erp/api-client';
import i18n from '../i18n';

const api = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  sendTest: vi.fn(),
  tenants: vi.fn(),
  plans: vi.fn(),
  errors: vi.fn(),
}));

vi.mock('@erp/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@erp/api-client')>()),
  notificationSettingsControllerGet: (...args: unknown[]) => api.getSettings(...args),
  notificationSettingsControllerUpdate: (...args: unknown[]) => api.updateSettings(...args),
  notificationSettingsControllerSendTest: (...args: unknown[]) => api.sendTest(...args),
  adminControllerList: (...args: unknown[]) => api.tenants(...args),
  adminPlansControllerList: (...args: unknown[]) => api.plans(...args),
  adminErrorsControllerList: (...args: unknown[]) => api.errors(...args),
}));

const { PlatformAdminPage } = await import('./PlatformAdminPage');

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

let root: Root | undefined;
let host: HTMLDivElement;
const ok = <T,>(data: T) => Promise.resolve({ data, status: 200, headers: new Headers() });

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  api.getSettings.mockReset().mockImplementation(() =>
    ok({
      signupNotifyEnabled: false,
      signupNotifyEmail: 'admin@example.test',
      mailerConfigured: true,
      fromEmail: 'from@example.test',
    }),
  );
  api.updateSettings.mockReset().mockImplementation((body: unknown) =>
    ok({
      signupNotifyEnabled: true,
      signupNotifyEmail: 'admin@example.test',
      mailerConfigured: true,
      fromEmail: 'from@example.test',
      ...((body ?? {}) as object),
    }),
  );
  api.sendTest.mockReset().mockRejectedValue(new ApiError(502, 'NOTIFICATION_SEND_FAILED', 'Provider failed'));
  api.tenants.mockReset().mockImplementation(() => ok({ items: [], page: 1, pageSize: 25, total: 0 }));
  api.plans.mockReset().mockImplementation(() => ok([]));
  api.errors.mockReset().mockImplementation(() => ok({ items: [], page: 1, pageSize: 25, total: 0 }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
});

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

describe('PlatformAdminPage notifications tab', () => {
  it('loads settings, saves them, and shows a test-send error', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={queryClient}>
          <AntApp>
            <PlatformAdminPage />
          </AntApp>
        </QueryClientProvider>,
      );
    });

    const tab = Array.from(host.querySelectorAll('[role="tab"]')).find((node) => node.textContent?.includes('Notifications'));
    expect(tab).toBeDefined();
    await act(async () => {
      tab!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(api.getSettings).toHaveBeenCalled();
    expect(host.textContent).toContain('Email when a new tenant signs up');

    const save = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Save');
    expect(save).toBeDefined();
    await act(async () => save!.click());
    await flush();
    expect(api.updateSettings).toHaveBeenCalledWith({
      signupNotifyEnabled: false,
      signupNotifyEmail: 'admin@example.test',
    });

    const email = host.querySelector('input[type="email"]');
    expect(email).toBeInstanceOf(HTMLInputElement);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(email, 'unsaved@example.test');
      email!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();

    const test = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Send test message'),
    );
    expect(test).toBeDefined();
    await act(async () => test!.click());
    await flush();
    expect(api.sendTest).toHaveBeenCalledWith({ email: 'unsaved@example.test' });
    expect(document.body.textContent).toContain('The notification could not be sent');

    api.sendTest.mockReset().mockImplementation(() => ok({ sent: true }));
    await act(async () => test!.click());
    await flush();
    expect(document.body.textContent).toContain('Test message sent to unsaved@example.test');
  });
});
