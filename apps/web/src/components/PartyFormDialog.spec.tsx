// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp } from 'antd';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyDto } from '@erp/api-client';
import { PartyFormDialog } from './PartyFormDialog';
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

const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@erp/api-client', async (original) => ({
  ...(await original<typeof import('@erp/api-client')>()),
  partiesControllerCreate: (...args: unknown[]) => api.create(...args),
  partiesControllerUpdate: (...args: unknown[]) => api.update(...args),
  apiFetchData: (...args: unknown[]) => api.fetch(...args),
}));

const createdParty = {
  id: 'party-created',
  code: 'SUP-NEW',
  nameAr: 'المورد الجديد',
  nameEn: 'New supplier',
  partyType: 'SUPPLIER',
  taxNumber: 'TAX-NEW',
  nationalId: 'NATIONAL-NEW',
  nationalIdKind: 'PN',
  phone: '+962790000001',
  creditLimit: '1250.500',
  paymentTermsDays: 30,
  isCashCustomer: false,
  isActive: false,
} as PartyDto;

const editingParty = {
  ...createdParty,
  id: 'party-existing',
  code: 'SUP-OLD',
  nameAr: 'المورد الحالي',
  nameEn: 'Existing supplier',
  taxNumber: 'TAX-OLD',
  nationalId: 'NATIONAL-OLD',
  phone: '+962790000002',
  creditLimit: '9750.250',
  paymentTermsDays: 45,
  isActive: true,
} as PartyDto;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let queryClient: QueryClient;

beforeEach(() => {
  api.fetch.mockResolvedValue([]);
});

function Harness({ editing, includeCode = true }: { editing?: PartyDto; includeCode?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <output data-testid="dialog-state">{open ? 'open' : 'closed'}</output>
      <PartyFormDialog
        open={open}
        editing={editing}
        initialValues={
          editing
            ? undefined
            : {
                code: includeCode ? 'SUP-NEW' : undefined,
                nameAr: 'المورد الجديد',
                nameEn: 'New supplier',
                partyType: 'SUPPLIER',
                taxNumber: 'TAX-NEW',
                nationalId: 'NATIONAL-NEW',
                nationalIdKind: 'PN',
                phone: '+962790000001',
                creditLimit: '1250.500',
                paymentTermsDays: 30,
                isCashCustomer: false,
                isActive: false,
              }
        }
        onSaved={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

async function renderDialog(editing?: PartyDto, includeCode = true) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <AntApp>
          <MemoryRouter>
            <Harness editing={editing} includeCode={includeCode} />
          </MemoryRouter>
        </AntApp>
      </QueryClientProvider>,
    );
  });
}

async function until(check: () => void) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      check();
      return;
    } catch {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
  check();
}

function saveButton(): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.form-dialog-footer button')].find(
    (candidate) => candidate.textContent?.includes(i18n.t('common.save')),
  );
  if (!button) throw new Error('Missing PartyFormDialog save button');
  return button;
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  api.create.mockReset().mockResolvedValue({ data: createdParty });
  api.update.mockReset().mockResolvedValue({ data: editingParty });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = undefined;
  host = undefined;
});

describe('PartyFormDialog persistence', () => {
  it('sends all create fields, closes, and invalidates the parties list', async () => {
    await renderDialog();
    await act(async () => saveButton().click());

    await until(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create).toHaveBeenCalledWith({
      code: 'SUP-NEW',
      nameAr: 'المورد الجديد',
      nameEn: 'New supplier',
      partyType: 'SUPPLIER',
      supplierTaxTreatment: 'STANDARD',
      taxExemptionExpiresAt: undefined,
      taxExemptionRef: undefined,
      taxTreatment: 'STANDARD',
      taxNumber: 'TAX-NEW',
      nationalId: 'NATIONAL-NEW',
      nationalIdKind: 'PN',
      phone: '+962790000001',
      creditLimit: '1250.500',
      paymentTermsDays: 30,
      isCashCustomer: false,
      isActive: false,
    });
    await until(() => expect(host?.querySelector('[data-testid="dialog-state"]')?.textContent).toBe('closed'));
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['parties'] });
  });

  it('creates without a code and displays the generated code', async () => {
    await renderDialog(undefined, false);
    expect(document.querySelector('input[placeholder="Automatic"]')).not.toBeNull();
    await act(async () => saveButton().click());
    await until(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0][0]).toMatchObject({ code: undefined });
    await until(() => expect(document.body.textContent).toContain('Generated code: SUP-NEW'));
  });

  it('sends all edit fields, closes, and invalidates the parties list', async () => {
    await renderDialog(editingParty);
    const codeField = [...document.querySelectorAll('.ant-form-item')].find((field) =>
      field.textContent?.includes(i18n.t('parties.code')),
    );
    const codeInput = codeField?.querySelector('input');
    expect(codeInput?.disabled).toBe(false);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(codeInput, 'SUP-EDITED');
      codeInput?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => saveButton().click());

    await until(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update).toHaveBeenCalledWith('party-existing', {
      code: 'SUP-EDITED',
      defaultPriceListId: null,
      nameAr: 'المورد الحالي',
      nameEn: 'Existing supplier',
      partyType: 'SUPPLIER',
      supplierTaxTreatment: 'STANDARD',
      taxExemptionExpiresAt: null,
      taxExemptionRef: null,
      taxTreatment: 'STANDARD',
      taxNumber: 'TAX-OLD',
      nationalId: 'NATIONAL-OLD',
      nationalIdKind: 'PN',
      phone: '+962790000002',
      creditLimit: '9750.250',
      paymentTermsDays: 45,
      isCashCustomer: false,
      isActive: true,
    });
    await until(() => expect(host?.querySelector('[data-testid="dialog-state"]')?.textContent).toBe('closed'));
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['parties'] });
  });
});
