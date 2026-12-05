import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useAuth as UseAuth } from './auth/AuthContext';
import i18n from './i18n';
import { App } from './App';

type AuthState = ReturnType<typeof UseAuth>;

// The signed-in session each test renders; read by the mocked useAuth.
const session = vi.hoisted(() => ({ state: null as unknown }));
vi.mock('./auth/AuthContext', () => ({ useAuth: () => session.state }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Permission codes as GET /me lists them (apps/api/src/common/permissions/permissions.ts). */
const ACCOUNTANT = [
  'tenant.read', 'branch.manage', 'company.manage', 'settings.manage', 'account.manage', 'journal.manage',
  'journal.post', 'fiscal.manage', 'fiscal.close', 'parties.manage', 'sales.manage', 'sales.post',
  'sales.return', 'purchase.manage', 'purchase.post', 'purchase.return', 'treasury.manage',
  'einvoice.manage', 'reports.view', 'audit.view', 'import_export.manage', 'onboarding.manage',
];
const OWNER = [...ACCOUNTANT, 'user.manage', 'item.manage', 'warehouse.manage', 'stock.movement'];
const VIEWER = ['tenant.read', 'reports.view'];

function signedIn(roleCode: string, permissions: string[]): AuthState {
  return {
    status: 'authed',
    me: {
      user: {
        id: 'u1',
        email: 'rana@a.test',
        fullName: 'Rana Haddad',
        locale: 'ar',
        isPlatformAdmin: false,
        mustChangePassword: false,
      },
      tenants: [
        {
          tenantId: 't1',
          tenantName: 'A Co',
          status: 'ACTIVE',
          roleCode,
          roleNameAr: roleCode === 'OWNER' ? 'مالك' : 'محاسب',
          roleNameEn: roleCode === 'OWNER' ? 'Owner' : 'Accountant',
          isCurrent: true,
        },
      ],
      currentTenant: {
        tenantId: 't1',
        name: 'A Co',
        status: 'ACTIVE',
        plan: null,
        modules: ['INVENTORY', 'TRADE', 'PAYROLL'],
      },
      currentMembership: {
        membershipId: 'm1',
        roleCode,
        permissions,
        approvalLimit: null,
        defaultBranchId: null,
        allBranches: true,
        companies: [],
        companyId: null,
        branches: [],
      },
      pendingInvitations: 0,
    },
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(async () => undefined),
    switchTenant: vi.fn(),
    branchId: null,
    setBranch: vi.fn(),
    companyId: null,
    setCompany: vi.fn(),
    refreshMe: vi.fn(),
    can: (permission) => permissions.includes(permission),
    hasModule: () => true,
    allBranches: true,
  };
}

/** Viewport `width` px wide, as antd's Grid.useBreakpoint reads it through matchMedia. */
function setViewport(width: number): void {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)/.exec(query);
    const max = /max-width:\s*(\d+)/.exec(query);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    };
  }) as typeof window.matchMedia;
}

/** Every API call the screens made; none is answered, each fails only when aborted. */
const requested: string[] = [];
const signals = new Map<string, AbortSignal | null | undefined>();
function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      requested.push(url);
      signals.set(url, init?.signal);
      // The company profile answers: setup not finished yet (the home banner shows).
      if (url === '/api/v1/company') {
        return Promise.resolve(
          new Response(JSON.stringify({ id: '1', nameAr: 'A Co', onboardingCompletedAt: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }),
  );
}

let pathname = '';
function LocationProbe() {
  pathname = useLocation().pathname;
  return null;
}

let root: Root;
let container: HTMLDivElement;

async function mount(path: string): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <AntApp>
          <MemoryRouter initialEntries={[path]}>
            <App />
            <LocationProbe />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    );
  });
}

/** Lets lazy pages load and effects settle until `check` passes. */
async function until(check: () => void): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      check();
      return;
    } catch (err) {
      if (i > 100) throw err;
      await act(async () => new Promise((r) => setTimeout(r, 20)));
    }
  }
}

const text = () => document.body.textContent ?? '';
/** Labels of the buttons on the ribbon's open strip (the active tab's screens). */
const sideMenu = () => [...container.querySelectorAll('.ribbon-strip .ribbon-label')].map((l) => l.textContent);
/** Opens a ribbon tab by its i18n key, as a user clicking it does. */
async function openTab(key: string): Promise<void> {
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === i18n.t(key));
  if (!tab) throw new Error(`no ribbon tab ${key}`);
  await act(async () => tab.click());
}
const usersListRequested = () => requested.some((u) => /\/api\/v1\/users(\?|$)/.test(u));

beforeEach(async () => {
  await i18n.changeLanguage('en');
  window.localStorage.setItem('erp.ribbonFolded', '0');
  requested.length = 0;
  signals.clear();
  stubFetch();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('screens follow the role permissions from GET /me', () => {
  beforeEach(() => setViewport(1280));

  it('shows the pending approval screen with refresh and sign-out actions', async () => {
    const state = signedIn('OWNER', OWNER);
    state.me!.currentTenant!.status = 'PENDING_APPROVAL';
    session.state = state;
    await mount('/');
    await until(() => expect(text()).toContain(i18n.t('auth.pendingApprovalMessage')));
    expect(text()).toContain('A Co');
    expect(container.querySelector('.ribbon')).toBeNull();

    const checkAgain = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === i18n.t('auth.checkAgain'),
    )!;
    const signOut = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === i18n.t('auth.logout'),
    )!;
    await act(async () => checkAgain.click());
    await act(async () => signOut.click());
    expect(state.refreshMe).toHaveBeenCalledTimes(1);
    expect(state.logout).toHaveBeenCalledTimes(1);
  });

  it('lets a platform admin open the platform console while the current tenant is pending', async () => {
    const state = signedIn('OWNER', OWNER);
    state.me!.user.isPlatformAdmin = true;
    state.me!.currentTenant!.status = 'PENDING_APPROVAL';
    session.state = state;
    await mount('/platform');
    await until(() => expect(text()).toContain(i18n.t('platform.title')));
    expect(text()).not.toContain(i18n.t('auth.pendingApprovalMessage'));
  });

  it('requires a temporary password change before showing pending approval', async () => {
    const state = signedIn('OWNER', OWNER);
    state.me!.currentTenant!.status = 'PENDING_APPROVAL';
    state.me!.user.mustChangePassword = true;
    session.state = state;
    await mount('/');
    await until(() => expect(text()).toContain(i18n.t('auth.mustChangeTitle')));
    expect(text()).not.toContain(i18n.t('auth.pendingApprovalMessage'));
  });

  it('offers Users to the owner and opens the page', async () => {
    session.state = signedIn('OWNER', OWNER);
    await mount('/users');
    expect(sideMenu()).toContain(i18n.t('nav.users'));
    await until(() => expect(usersListRequested()).toBe(true));
    expect(text()).not.toContain(i18n.t('access.title'));
  });

  it('hides Users from the accountant in the menu', async () => {
    session.state = signedIn('ACCOUNTANT', ACCOUNTANT);
    await mount('/');
    await openTab('nav.groupAdmin');
    expect(sideMenu()).not.toContain(i18n.t('nav.users'));
    // Everything else of the admin group is still there.
    expect(sideMenu()).toEqual(expect.arrayContaining([
      i18n.t('nav.branches'),
      i18n.t('nav.settings'),
      i18n.t('nav.voucherTypes'),
    ]));
  });

  it('shows the accountant "no access" on /users, without asking the API', async () => {
    session.state = signedIn('ACCOUNTANT', ACCOUNTANT);
    await mount('/users');
    await until(() => expect(text()).toContain(i18n.t('access.title')));
    expect(text()).toContain('Accountant');
    expect(usersListRequested()).toBe(false);

    const home = [...container.querySelectorAll('button')].find((b) => b.textContent === i18n.t('access.home'))!;
    await act(async () => home.click());
    expect(pathname).toBe('/');
  });

  it('removes the duplicate home actions and module grid', async () => {
    session.state = signedIn('VIEWER', VIEWER);
    await mount('/');
    await until(() => expect(text()).toContain('A Co'));
    expect(container.querySelector('.home-quick')).toBeNull();
    expect(container.querySelector('.home-groups')).toBeNull();
    await openTab('nav.groupAdmin');
    expect(sideMenu()).not.toContain(i18n.t('nav.settings'));
  });

  it('keeps quick actions on the ribbon home tab', async () => {
    session.state = signedIn('ACCOUNTANT', ACCOUNTANT);
    await mount('/');
    await openTab('nav.home');
    expect(sideMenu()).toContain(i18n.t('sales.newInvoice'));
  });
});

describe('the setup wizard follows settings.manage', () => {
  beforeEach(() => setViewport(1280));

  const banner = () => container.querySelector('.ant-alert');
  const buttonLabelled = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label);

  it('offers the owner the wizard from the home banner', async () => {
    session.state = signedIn('OWNER', OWNER);
    await mount('/');
    await until(() => expect(banner()).not.toBeNull());
    expect(banner()!.textContent).toContain(i18n.t('setup.bannerTitle'));
    await act(async () => buttonLabelled(i18n.t('setup.open'))!.click());
    expect(pathname).toBe('/setup');
  });

  it('tells a viewer who can finish setup, without a button into the wizard', async () => {
    session.state = signedIn('VIEWER', VIEWER);
    await mount('/');
    await until(() => expect(banner()).not.toBeNull());
    expect(banner()!.textContent).toContain(i18n.t('setup.pendingTitle'));
    expect(banner()!.textContent).toContain(i18n.t('setup.askOwner'));
    expect(buttonLabelled(i18n.t('setup.open'))).toBeUndefined();
  });

  it('shows a viewer "no access" on /setup, without asking the API', async () => {
    session.state = signedIn('VIEWER', VIEWER);
    await mount('/setup');
    await until(() => expect(text()).toContain(i18n.t('access.title')));
    expect(requested.some((u) => u.includes('/tax-categories'))).toBe(false);
  });

  it('links help sections only to screens the role can open', async () => {
    const helpLinks = async () => {
      await until(() => expect(text()).toContain(i18n.t('help.start.title')));
      return [...container.querySelectorAll('button')].filter((b) => b.textContent === i18n.t('help.open')).length;
    };
    session.state = signedIn('VIEWER', VIEWER);
    await mount('/help');
    // Only the open "start" section renders its body: the wizard is not for a viewer.
    expect(await helpLinks()).toBe(0);
    act(() => root.unmount());
    container.remove();

    session.state = signedIn('OWNER', OWNER);
    await mount('/help');
    expect(await helpLinks()).toBe(1);
  });
});

describe('leaving a screen cancels its requests (WEB-05)', () => {
  beforeEach(() => setViewport(1280));

  it('aborts the branches list when the user goes home before it answers', async () => {
    session.state = signedIn('OWNER', OWNER);
    await mount('/branches');
    const url = '/api/v1/branches';
    await until(() => expect(signals.get(url)).toBeInstanceOf(AbortSignal));
    const signal = signals.get(url)!;
    expect(signal.aborted).toBe(false);

    await openTab('nav.home');
    const home = container.querySelector<HTMLAnchorElement>('.ribbon-link[href="/"]')!;
    await act(async () => home.click());
    expect(pathname).toBe('/');
    await until(() => expect(signal.aborted).toBe(true));
  });

  it('aborts a request when its page unmounts', async () => {
    session.state = signedIn('OWNER', OWNER);
    await mount('/accounts');
    const url = '/api/v1/accounts';
    await until(() => expect(signals.get(url)).toBeInstanceOf(AbortSignal));
    const signal = signals.get(url)!;
    act(() => root.unmount());
    await until(() => expect(signal.aborted).toBe(true));
    // afterEach unmounts again; give it a fresh root to unmount.
    root = createRoot(container);
  });
});

describe('the ribbon replaces the side menu above phone width (ADR-029)', () => {
  const menuButton = () => container.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t('nav.menu')}"]`);

  it('shows the ribbon and no side menu on desktop, and no menu button', async () => {
    setViewport(1280);
    session.state = signedIn('OWNER', OWNER);
    await mount('/accounts');
    await until(() => expect(container.querySelector('.ribbon')).not.toBeNull());
    expect(container.querySelector('.app-sider')).toBeNull();
    expect(container.querySelector('.ribbon.is-compact')).toBeNull();
    expect(menuButton()).toBeNull();
  });

  it('shows the compact ribbon on tablets', async () => {
    setViewport(800);
    session.state = signedIn('OWNER', OWNER);
    await mount('/accounts');
    await until(() => expect(container.querySelector('.ribbon.is-compact')).not.toBeNull());
    expect(container.querySelector('.app-sider')).toBeNull();
  });

  it('keeps the menu drawer on phones, with no ribbon', async () => {
    setViewport(375);
    session.state = signedIn('OWNER', OWNER);
    await mount('/accounts');
    await until(() => expect(menuButton()).not.toBeNull());
    expect(container.querySelector('.ribbon')).toBeNull();
    await act(async () => menuButton()!.click());
    await until(() => expect(document.body.querySelector('.ant-menu-item')).not.toBeNull());
    const menuLabels = [...document.body.querySelectorAll<HTMLElement>('.ant-menu-item')].map((item) =>
      item.textContent?.trim(),
    );
    expect(menuLabels).toContain(i18n.t('reports.incomeStatement'));
    expect(menuLabels).toContain(i18n.t('stock.valuation'));
    expect(menuLabels).toContain(i18n.t('payroll.reports.title'));
  });
});

describe('phone user menu (UI-10)', () => {
  beforeEach(() => setViewport(375));

  const trigger = () => container.querySelector<HTMLButtonElement>('button.topbar-user-menu')!;
  const menuItem = (label: string) =>
    [...document.body.querySelectorAll<HTMLElement>('.ant-dropdown-menu-item')].find((li) => li.textContent === label);

  async function openMenu(): Promise<void> {
    await act(async () => trigger().click());
    await until(() => expect(menuItem(i18n.t('auth.logout'))).toBeDefined());
  }

  beforeEach(async () => {
    session.state = signedIn('OWNER', OWNER);
    await mount('/accounts');
    await until(() => expect(trigger()).not.toBeNull());
  });

  it('is a labelled menu button whose expanded state follows the menu', async () => {
    expect(container.querySelector('.topbar-user')).toBeNull();
    expect(trigger().getAttribute('aria-label')).toBe(i18n.t('ui.userMenu'));
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    await openMenu();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it("heads the menu with the user's name, not as a disabled item", async () => {
    await openMenu();
    const heading = document.body.querySelector('.topbar-menu-user');
    expect(heading?.textContent).toBe('Rana Haddad');
    expect(heading?.closest('.ant-dropdown-menu-item-disabled')).toBeNull();
    const labels = [...document.body.querySelectorAll('.ant-dropdown-menu-item')].map((li) => li.textContent);
    expect(labels).toEqual([
      i18n.t('help.title'),
      i18n.t('language.switchTo'),
      i18n.t('auth.changePassword'),
      i18n.t('auth.logout'),
    ]);
  });

  it('opens help', async () => {
    await openMenu();
    await act(async () => menuItem(i18n.t('help.title'))!.click());
    expect(pathname).toBe('/help');
  });

  it('switches the language', async () => {
    await openMenu();
    await act(async () => menuItem(i18n.t('language.switchTo'))!.click());
    expect(i18n.language).toBe('ar');
  });

  it('opens the change-password dialog', async () => {
    await openMenu();
    await act(async () => menuItem(i18n.t('auth.changePassword'))!.click());
    await until(() => expect(document.body.querySelector('.ant-modal')).not.toBeNull());
  });

  it('signs out and returns to the home path', async () => {
    await openMenu();
    await act(async () => menuItem(i18n.t('auth.logout'))!.click());
    expect((session.state as AuthState).logout).toHaveBeenCalledTimes(1);
    expect(pathname).toBe('/');
  });
});
