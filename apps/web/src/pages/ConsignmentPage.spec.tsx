import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ enabled: false, tradeEnabled: false }));

vi.mock('antd', async (importOriginal) => {
  const React = await import('react');
  const actual = await importOriginal<typeof import('antd')>();
  const text = ({ children }: { children?: ReactNode }) => React.createElement('span', null, children);
  return {
    ...actual,
    Button: ({ children, disabled, onClick }: { children?: ReactNode; disabled?: boolean; onClick?: () => void }) =>
      React.createElement('button', { disabled, onClick }, children),
    Input: () => null,
    InputNumber: () => null,
    Modal: () => null,
    Select: () => null,
    Table: () => null,
    Tabs: ({ items }: { items: { children: ReactNode }[] }) =>
      React.createElement('div', null, items[0]?.children),
    Typography: { ...actual.Typography, Text: text },
    message: { useMessage: () => [{ error: vi.fn(), warning: vi.fn() }, null] },
  };
});
vi.mock('@tanstack/react-query', () => ({
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({ data: [], isLoading: false, isSuccess: true }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ can: () => true, hasModule: () => state.tradeEnabled }),
}));
vi.mock('../components/CompanyProfileForm', () => ({
  useCompany: () => ({ data: { consignmentEnabled: state.enabled }, isLoading: false }),
}));
vi.mock('../components/EmptyCta', () => ({ EmptyCta: () => null }));
vi.mock('../components/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('../components/ResponsiveTable', () => ({ ResponsiveTable: () => null }));
vi.mock('../components/WinForm', () => ({
  ReportCriteria: ({ actions, children }: { actions?: ReactNode; children?: ReactNode }) =>
    <div>{actions}{children}</div>,
  WinField: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  WinGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/DatePicker', () => ({ DatePicker: () => null }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { ConsignmentPage } = await import('./ConsignmentPage');

describe('ConsignmentPage', () => {
  it('hides all temporary-receipt content when the company setting is off', () => {
    state.enabled = false;
    expect(renderToStaticMarkup(<ConsignmentPage />)).toBe('');
  });

  it('hides supplier invoice creation and explains the TRADE requirement when disabled', () => {
    state.enabled = true;
    state.tradeEnabled = false;
    const markup = renderToStaticMarkup(<ConsignmentPage />);
    expect(markup).toContain('consignment.tradeRequired');
    expect(markup).not.toContain('consignment.createSupplierInvoice');
  });

  it('shows supplier invoice creation when TRADE is enabled', () => {
    state.enabled = true;
    state.tradeEnabled = true;
    const markup = renderToStaticMarkup(<ConsignmentPage />);
    expect(markup).toContain('consignment.createSupplierInvoice');
    expect(markup).not.toContain('consignment.tradeRequired');
  });
});
