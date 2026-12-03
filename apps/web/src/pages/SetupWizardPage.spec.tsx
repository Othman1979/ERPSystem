import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inventoryEnabled: false,
  queryOptions: [] as { queryKey: string[]; enabled?: boolean }[],
  mutationCalls: [] as (() => unknown)[],
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Form = Object.assign(Container, { useForm: () => [{}], Item: Container });
  return {
    ...actual,
    Alert: Container,
    App: { useApp: () => ({ message: { error: vi.fn(), success: vi.fn() } }) },
    Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) =>
      <button onClick={onClick}>{children}</button>,
    Card: Container,
    Form,
    Input: () => null,
    Result: Container,
    Space: Container,
    Steps: () => null,
    Table: () => null,
    Tag: Container,
    Typography: { Paragraph: Container, Text: Container, Title: Container },
  };
});
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: { mutationFn: () => unknown }) => ({
    mutate: () => state.mutationCalls.push(options.mutationFn),
    isPending: false,
  }),
  useQuery: (options: { queryKey: string[]; enabled?: boolean }) => {
    state.queryOptions.push(options);
    return { data: [], isLoading: false, isSuccess: true };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ hasModule: () => state.inventoryEnabled }),
}));
vi.mock('../components/CompanyProfileForm', () => ({
  CompanyProfileForm: () => null,
  useCompany: () => ({ data: { address: null, taxNumber: null, onboardingCompletedAt: null }, isLoading: false }),
}));
vi.mock('../components/DatePicker', () => ({ DatePicker: () => null }));
vi.mock('../components/EnterNav', () => ({ EnterNav: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock('../components/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('../hooks/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { SetupWizardPage } = await import('./SetupWizardPage');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SetupWizardPage', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    state.inventoryEnabled = false;
    state.queryOptions = [];
    state.mutationCalls = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('skips warehouse lookup and form when INVENTORY is disabled while keeping setup completion reachable', async () => {
    await act(async () => root.render(<SetupWizardPage />));
    const warehouseQuery = state.queryOptions.find((query) => query.queryKey[0] === 'warehouses');
    expect(warehouseQuery?.enabled).toBe(false);

    for (let step = 0; step < 4; step += 1) {
      const next = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'setup.next');
      await act(async () => next?.click());
    }
    expect(container.textContent).toContain('setup.stepBranchCashBox');
    expect(container.textContent).not.toContain('setup.warehouseName');
    expect(container.textContent).not.toContain('setup.createWarehouse');

    for (let step = 0; step < 2; step += 1) {
      const next = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'setup.next');
      await act(async () => next?.click());
    }
    expect(container.textContent).toContain('setup.finish');
    const finish = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'setup.finish');
    await act(async () => finish?.click());
    expect(state.mutationCalls).toHaveLength(1);
  });
});
