import { ActiveTag } from '../components/StatusTag';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BankOutlined, PlusOutlined, SaveOutlined, WalletOutlined } from '@ant-design/icons';
import {
  Button,
  Radio,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  message,
} from 'antd';
import { DatePicker } from '../components/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { formatDate } from '../format/date';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthContext';
import { PERMISSIONS } from '../auth/permissions';
import {
  branchesControllerList,
  partiesControllerList,
  purchasesControllerListInvoices as listPurchaseInvoices,
  salesControllerListInvoices as listSalesInvoices,
  treasuryControllerCreateBankAccount,
  treasuryControllerCreateCashBox,
  treasuryControllerCreatePayment,
  treasuryControllerCreateReceipt,
  treasuryControllerGetPayment,
  treasuryControllerGetReceipt,
  treasuryControllerDeleteBankAccount,
  treasuryControllerDeleteCashBox,
  treasuryControllerListBankAccounts,
  treasuryControllerListCashBoxes,
  treasuryControllerListPayments,
  treasuryControllerListReceipts,
  treasuryControllerAllocatePayment,
  treasuryControllerAllocateReceipt,
  treasuryControllerCancelAllocation,
  treasuryControllerReversePayment,
  treasuryControllerReverseReceipt,
  treasuryControllerPostPayment,
  treasuryControllerPostReceipt,
  treasuryControllerUnpostPayment,
  treasuryControllerUnpostReceipt,
  treasuryControllerUpdateBankAccount,
  treasuryControllerUpdateCashBox,
  type AllocationDto,
  type BankAccountListItemDto,
  type CashBoxListItemDto,
  type PartyDto,
  type PaymentDetailDto,
  type PaymentListItemDto,
  type PurchaseInvoiceListItemDto,
  type ReceiptDetailDto,
  type ReceiptListItemDto,
  type SalesInvoiceListItemDto,
  type TreasuryAllocationDto,
  type TreasuryControllerListPaymentsSort,
  type TreasuryControllerListReceiptsSort,
} from '@erp/api-client';
import { FormDialog, FormSection } from '../components/FormDialog';
import { PartyFormDialog } from '../components/PartyFormDialog';
import { PageHeader } from '../components/PageHeader';
import { EmptyCta } from '../components/EmptyCta';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { EditRowButton } from '../components/EditRowButton';
import { tableLocale } from '../components/QueryState';
import { ListToolbar, matchesSearch } from '../components/ListToolbar';
import { PrintPdfButton } from '../components/PrintPdfButton';
import { codeAndName, displayName } from '../i18n/displayName';
import { EnterNav } from '../components/EnterNav';
import { ReverseButton } from '../components/ReverseButton';
import { idemHeaders } from '../idempotency';
import { useNewFromUrl } from '../useNewFromUrl';
import { useSearchParams } from 'react-router';
import { selectCashBank, useAccounts } from '../hooks/useAccounts';
import { BalancesTab } from './treasury/BalancesTab';
import { BankReconciliationTab } from './treasury/BankReconciliationTab';
import { ChequesTab } from './treasury/ChequesTab';
import { TransfersTab } from './treasury/TransfersTab';
import { DraftVoucherButton } from './treasury/AmendVoucherDialog';
import { enterTo, focusNamedField, GridSelect } from '../components/GridSelect';
import { DocField, DocFields, DocLayout, DocValue, useDocShortcuts } from '../components/DocLayout';
import { amountCell } from '../format/cells';
import { dec, formatAmount, sum } from '../format/number';
import { usePagedQuery, type Page } from '../hooks/usePagedQuery';
import { PICKER_PAGE_SIZE, useRemoteOptions } from '../hooks/useRemoteOptions';
import { useCostCenters } from '../hooks/useCostCenters';
import { useEntryDraft } from '../hooks/useEntryDraft';
import { documentLockHeaders } from '../hooks/useDocumentLock';
import { useDocumentLockStatus } from '../hooks/useDocumentLockStatus';
import { DocumentLockBanner } from '../components/DocumentLockBanner';
import { CostCenterLabel, CostCenterSelect } from '../components/CostCenterField';
import { LIVE_REFRESH_MS, PICKER_FRESH_MS, refetchIfOlderThan } from '../liveRefresh';
import { apiErrorText } from '../api/errors';

// ------------------------------------------------------------- types

type Party = PartyDto;
type CashBox = CashBoxListItemDto;
type BankAccount = BankAccountListItemDto;
/** A receipt or a payment in the list. */
type Voucher = ReceiptListItemDto | PaymentListItemDto;
const isFullyUnallocated = (voucher: Voucher | VoucherDetail) => {
  const unallocatedAmount = 'unallocatedAmount' in voucher ? voucher.unallocatedAmount : undefined;
  return typeof unallocatedAmount !== 'string' || dec(voucher.amount).eq(dec(unallocatedAmount));
};
/** A receipt or a payment with its allocations. */
type VoucherDetail = ReceiptDetailDto | PaymentDetailDto;
/** An open invoice to allocate against: a sales invoice for a receipt, a purchase invoice for a payment. */
type OpenInvoice = SalesInvoiceListItemDto | PurchaseInvoiceListItemDto;

interface VoucherEntryDraft {
  idemKey?: string;
  voucherDate: string;
  partyType: 'CUSTOMER' | 'SUPPLIER';
  partyId: string | null;
  partyOption: { value: string; label: string } | null;
  cashAccountId: string | null;
  cashAccountLabel: string | null;
  amount: string | null;
  referenceNo: string;
  description: string;
  method: 'CASH' | 'CHEQUE';
  chequeNo: string;
  bankName: string;
  dueDate: string | null;
  allocations: { documentId: string; amount: string | null }[];
  autoAllocate: boolean;
  costCenterId: string | null;
}

/** Receipts and payments name their number and date fields differently. */
const voucherNoOf = (v: Voucher | VoucherDetail) => ('receiptNo' in v ? v.receiptNo : v.paymentNo);
const voucherDateOf = (v: Voucher | VoucherDetail) => ('receiptDate' in v ? v.receiptDate : v.paymentDate);

/** Form values of the cash box dialog. `code` is only shown when creating. */
interface CashBoxForm {
  code?: string;
  name: string;
  accountId: string;
  /** Empty = every branch. */
  branchId?: string;
  isActive?: boolean;
}
/** Form values of the bank account dialog. */
interface BankAccountForm {
  bankName: string;
  accountNoMasked?: string;
  ibanMasked?: string;
  accountId: string;
  isActive?: boolean;
}

// ------------------------------------------------------------- lookups

/** Open invoices are read in pages of this size (the API's maximum). */
const OPEN_INVOICE_PAGE_SIZE = 100;

/**
 * Every row of a numbered list, page by page, until the server's total is in.
 * Stops on an empty page too, so a total that moved cannot loop forever.
 */
async function fetchAllOpenInvoices<T extends OpenInvoice>(
  fetchPage: (page: number, signal: AbortSignal) => Promise<Page<T>>,
  signal: AbortSignal,
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page += 1) {
    const res = await fetchPage(page, signal);
    rows.push(...res.items);
    if (res.items.length === 0 || rows.length >= res.total) return rows;
  }
}

function useTreasuryLookups() {
  const accounts = useAccounts(selectCashBank);

  const cashAccounts = useMemo(
    () => (accounts.data ?? []).map((a) => ({ value: a.id, label: codeAndName(a) })),
    [accounts.data],
  );
  // A cheque is drawn on, or deposited into, a bank account only (ADR-037).
  const bankAccounts = useMemo(
    () => (accounts.data ?? []).filter((a) => a.controlType === 'BANK').map((a) => ({ value: a.id, label: codeAndName(a) })),
    [accounts.data],
  );

  return { cashAccounts, bankAccounts, accountsQuery: accounts };
}

/** Parties for a voucher's picker: the API includes BOTH for customer/supplier selections. */
function pickParties(side: 'CUSTOMER' | 'SUPPLIER', q: string | undefined, signal: AbortSignal): Promise<Party[]> {
  return partiesControllerList(
    { partyType: side, pageSize: PICKER_PAGE_SIZE, ...(q ? { q } : {}) },
    { signal },
  ).then((r) => r.data.items);
}

// ------------------------------------------------------------- page

export function TreasuryPage() {
  const { t } = useTranslation();
  // ?tab=receipts (home quick actions) opens straight on that tab.
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => params.get('tab') ?? 'boxes');
  const lookups = useTreasuryLookups();
  return (
    <div>
      <PageHeader title={t('nav.treasury')} />
      <Tabs
        activeKey={tab}
        onChange={setTab}
        destroyOnHidden
        items={[
          { key: 'boxes', label: t('treasury.cashBoxes'), children: <CashBoxesTab /> },
          { key: 'banks', label: t('treasury.bankAccounts'), children: <BankAccountsTab /> },
          { key: 'receipts', label: t('treasury.receipts'), children: <ReceiptsTab /> },
          { key: 'payments', label: t('treasury.payments'), children: <PaymentsTab /> },
          {
            key: 'transfers',
            label: t('treasury.transfers'),
            children: <TransfersTab cashAccounts={lookups.cashAccounts} />,
          },
          { key: 'balances', label: t('treasury.balances'), children: <BalancesTab /> },
          { key: 'cheques', label: t('cheques.tab'), children: <ChequesTab bankAccounts={lookups.bankAccounts} /> },
          { key: 'reconciliation', label: t('bankRec.tab'), children: <BankReconciliationTab /> },
        ]}
      />
    </div>
  );
}

// ------------------------------------------------------------- cash boxes

function CashBoxesTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<CashBox | null>(null);
  const [form] = Form.useForm();
  const [apiMessage, contextHolder] = message.useMessage();
  const lookups = useTreasuryLookups();

  const boxesQuery = useQuery({
    queryKey: ['cash-boxes'],
    queryFn: ({ signal }) => treasuryControllerListCashBoxes({ signal }).then((r) => r.data),
  });
  const { data: boxes, isLoading } = boxesQuery;

  // Same query key as the Branches page, so the list is shared.
  const branchesQuery = useQuery({
    queryKey: ['branches'],
    queryFn: ({ signal }) => branchesControllerList({ signal }).then((r) => r.data),
  });
  const branchOptions = (branchesQuery.data ?? []).map((b) => ({ value: b.id, label: displayName(b) }));

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['cash-boxes'] });
  const onError = (err: unknown) =>
    void apiMessage.error(apiErrorText(t, err));

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ isActive: true });
    setModalOpen(true);
  };
  const openEdit = (b: CashBox) => {
    setEditing(b);
    form.setFieldsValue({
      code: b.code,
      name: b.name,
      accountId: undefined,
      branchId: b.branchId ?? undefined,
      isActive: b.isActive,
    });
    setModalOpen(true);
  };

  const save = useMutation({
    mutationFn: async (values: CashBoxForm) => {
      if (editing) {
        // An emptied branch is null: the box goes back to every branch.
        return (await treasuryControllerUpdateCashBox(editing.id, {
          name: values.name,
          accountId: values.accountId,
          isActive: values.isActive,
          branchId: values.branchId ?? null,
        })).data;
      }
      return (await treasuryControllerCreateCashBox({
        code: values.code?.trim() ? values.code : undefined,
        name: values.name,
        accountId: values.accountId,
        branchId: values.branchId,
        isActive: values.isActive,
      })).data;
    },
    onSuccess: (saved) => {
      const generatedCode = !editing && !form.getFieldValue('code')?.trim();
      apiMessage.success(
        generatedCode ? t('sequences.generatedCode', { code: saved.code }) : t('common.saved'),
      );
      setModalOpen(false);
      invalidate();
    },
    onError,
  });
  const del = useMutation({
    mutationFn: (id: string) => treasuryControllerDeleteCashBox(id),
    onSuccess: () => {
      apiMessage.success(t('common.deleted'));
      invalidate();
    },
    onError,
  });

  const columns = [
    { title: t('treasury.code'), dataIndex: 'code', width: 110 },
    { title: t('treasury.name'), dataIndex: 'name' },
    {
      title: t('treasury.linkedAccount'),
      dataIndex: 'account',
      render: (_: unknown, b: CashBox) => (b.account ? codeAndName(b.account) : '—'),
    },
    {
      title: t('common.status'),
      dataIndex: 'isActive',
      width: 100,
      render: (v: boolean) => <ActiveTag active={v} />,
    },
    {
      title: t('common.actions'), key: 'actions',
      width: 170,
      render: (_: unknown, b: CashBox) => (
        <Space>
          <Button size="small" onClick={() => openEdit(b)}>{t('common.edit')}</Button>
          <Popconfirm title={t('common.deleteConfirm')} onConfirm={() => del.mutate(b.id)}>
            <Button size="small" danger>{t('common.delete')}</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const shown = (boxes ?? []).filter((b) =>
    matchesSearch(search, b.code, b.name, b.account ? codeAndName(b.account) : null),
  );

  return (
    <div>
      {contextHolder}
      <ListToolbar
        search={search}
        onSearch={setSearch}
        count={shown.length}
        actions={<Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>{t('treasury.newCashBox')}</Button>}
      />
      <Table rowKey="id" loading={isLoading} dataSource={shown} locale={tableLocale(boxesQuery)} columns={columns} size="small" pagination={false}  scroll={{ x: 'max-content' }}/>
      <FormDialog open={modalOpen} title={editing ? t('treasury.editCashBox') : t('treasury.newCashBox')} onCancel={() => setModalOpen(false)} onSave={() => form.submit()} saving={save.isPending} destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}>
          <FormSection
            title={t('treasury.cashBoxDetails')}
            icon={<WalletOutlined />}
            extra={
              <>
                {t('common.active')}
                <Form.Item name="isActive" valuePropName="checked" noStyle>
                  <Switch size="small" />
                </Form.Item>
              </>
            }
          >
          {!editing && (
            <Form.Item name="code" label={t('treasury.code')}>
              <Input maxLength={50} placeholder={t('sequences.automatic')} />
            </Form.Item>
          )}
          <Form.Item name="name" label={t('treasury.name')} rules={[{ required: true }]} className="span-2">
            <Input maxLength={191} />
          </Form.Item>
          <Form.Item name="branchId" label={t('treasury.branch')} className="span-all">
            <Select allowClear showSearch optionFilterProp="label" placeholder={t('treasury.allBranches')} options={branchOptions} />
          </Form.Item>
          <Form.Item name="accountId" label={t('treasury.linkedAccount')} rules={[{ required: true }]} extra={editing ? t('treasury.accountLocked') : undefined} className="span-all">
            <Select
              showSearch
              optionFilterProp="label"
              disabled={!!editing}
              options={lookups.cashAccounts}
            />
          </Form.Item>
          </FormSection>
        </Form>
      </FormDialog>
    </div>
  );
}

// ------------------------------------------------------------- bank accounts

function BankAccountsTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<BankAccount | null>(null);
  const [form] = Form.useForm();
  const [apiMessage, contextHolder] = message.useMessage();
  const lookups = useTreasuryLookups();

  const banksQuery = useQuery({
    queryKey: ['bank-accounts'],
    queryFn: ({ signal }) => treasuryControllerListBankAccounts({ signal }).then((r) => r.data),
  });
  const { data: banks, isLoading } = banksQuery;

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
  const onError = (err: unknown) =>
    void apiMessage.error(apiErrorText(t, err));

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ isActive: true });
    setModalOpen(true);
  };
  const openEdit = (b: BankAccount) => {
    setEditing(b);
    form.setFieldsValue({
      bankName: b.bankName,
      accountNoMasked: b.accountNoMasked ?? undefined,
      ibanMasked: b.ibanMasked ?? undefined,
      accountId: undefined,
      isActive: b.isActive,
    });
    setModalOpen(true);
  };

  const save = useMutation({
    mutationFn: (values: BankAccountForm): Promise<unknown> => {
      if (editing) {
        // An emptied account number or IBAN is null, which clears it.
        return treasuryControllerUpdateBankAccount(editing.id, {
          bankName: values.bankName,
          accountNoMasked: values.accountNoMasked?.trim() || null,
          ibanMasked: values.ibanMasked?.trim() || null,
          accountId: values.accountId,
          isActive: values.isActive,
        });
      }
      return treasuryControllerCreateBankAccount({
        bankName: values.bankName,
        accountNoMasked: values.accountNoMasked,
        ibanMasked: values.ibanMasked,
        accountId: values.accountId,
        isActive: values.isActive,
      });
    },
    onSuccess: () => {
      apiMessage.success(t('common.saved'));
      setModalOpen(false);
      invalidate();
    },
    onError,
  });
  const del = useMutation({
    mutationFn: (id: string) => treasuryControllerDeleteBankAccount(id),
    onSuccess: () => {
      apiMessage.success(t('common.deleted'));
      invalidate();
    },
    onError,
  });

  const columns = [
    { title: t('treasury.bankName'), dataIndex: 'bankName' },
    { title: t('treasury.accountNo'), dataIndex: 'accountNoMasked', width: 140, render: (v?: string | null) => v ?? '—' },
    { title: t('treasury.iban'), dataIndex: 'ibanMasked', width: 180, render: (v?: string | null) => v ?? '—' },
    {
      title: t('treasury.linkedAccount'),
      dataIndex: 'account',
      render: (_: unknown, b: BankAccount) => (b.account ? codeAndName(b.account) : '—'),
    },
    {
      title: t('common.status'),
      dataIndex: 'isActive',
      width: 100,
      render: (v: boolean) => <ActiveTag active={v} />,
    },
    {
      title: t('common.actions'), key: 'actions',
      width: 170,
      render: (_: unknown, b: BankAccount) => (
        <Space>
          <Button size="small" onClick={() => openEdit(b)}>{t('common.edit')}</Button>
          <Popconfirm title={t('common.deleteConfirm')} onConfirm={() => del.mutate(b.id)}>
            <Button size="small" danger>{t('common.delete')}</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const shown = (banks ?? []).filter((b) =>
    matchesSearch(search, b.bankName, b.accountNoMasked, b.account ? codeAndName(b.account) : null),
  );

  return (
    <div>
      {contextHolder}
      <ListToolbar
        search={search}
        onSearch={setSearch}
        count={shown.length}
        actions={<Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>{t('treasury.newBankAccount')}</Button>}
      />
      <Table rowKey="id" loading={isLoading} dataSource={shown} locale={tableLocale(banksQuery)} columns={columns} size="small" pagination={false}  scroll={{ x: 'max-content' }}/>
      <FormDialog open={modalOpen} title={editing ? t('treasury.editBankAccount') : t('treasury.newBankAccount')} onCancel={() => setModalOpen(false)} onSave={() => form.submit()} saving={save.isPending} destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}>
          <FormSection
            title={t('treasury.bankAccountDetails')}
            icon={<BankOutlined />}
            extra={
              <>
                {t('common.active')}
                <Form.Item name="isActive" valuePropName="checked" noStyle>
                  <Switch size="small" />
                </Form.Item>
              </>
            }
          >
            <Form.Item name="bankName" label={t('treasury.bankName')} rules={[{ required: true }]} className="span-all">
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="accountNoMasked" label={t('treasury.accountNo')}>
              <Input maxLength={50} />
            </Form.Item>
            <Form.Item name="ibanMasked" label={t('treasury.iban')} className="span-2">
              <Input maxLength={50} />
            </Form.Item>
            <Form.Item name="accountId" label={t('treasury.linkedAccount')} rules={[{ required: true }]} extra={t('treasury.accountLocked')} className="span-all">
              <Select showSearch optionFilterProp="label" disabled={!!editing} options={lookups.cashAccounts} />
            </Form.Item>
          </FormSection>
        </Form>
      </FormDialog>
    </div>
  );
}

// ------------------------------------------------------------- vouchers

function VouchersTab({ kind }: { kind: 'receipt' | 'payment' }) {
  const { t } = useTranslation();
  const { can } = useAuth();
  const canManage = can(PERMISSIONS.TREASURY_MANAGE);
  const canUnpost = can(PERMISSIONS.TREASURY_UNPOST);
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  useNewFromUrl(() => setModalOpen(true));
  const [viewId, setViewId] = useState<string | null>(null);
  const [autoStartAmendId, setAutoStartAmendId] = useState<string | null>(null);
  const [draftEditOpen, setDraftEditOpen] = useState(false);
  const [unpostId, setUnpostId] = useState<string | null>(null);
  const [unpostReason, setUnpostReason] = useState('');
  const costCenters = useCostCenters();
  const [api, contextHolder] = message.useMessage();
  const onError = (err: unknown) =>
    void api.error(apiErrorText(t, err));
  // Server-paged (ADR-022): search (number, party, cash account, description), sort and page go to the API.
  const numberKey = kind === 'receipt' ? 'receiptNo' : 'paymentNo';
  const dateKey = kind === 'receipt' ? 'receiptDate' : 'paymentDate';
  const list = usePagedQuery<
    Voucher,
    Record<string, string | undefined>,
    TreasuryControllerListReceiptsSort | TreasuryControllerListPaymentsSort
  >({
    key: [kind === 'receipt' ? 'receipts' : 'payments', 'list'],
    filters: {},
    defaultSort: `-${dateKey}`,
    fetch: async (params, signal) => {
      // The hook's `sort` is the union of both kinds' keys; each branch narrows it to its own enum.
      const sort = params.sort;
      const res =
        kind === 'receipt'
          ? await treasuryControllerListReceipts(
              { ...params, sort: sort as TreasuryControllerListReceiptsSort | undefined },
              { signal },
            )
          : await treasuryControllerListPayments(
              { ...params, sort: sort as TreasuryControllerListPaymentsSort | undefined },
              { signal },
            );
      return res.data;
    },
    enabled: !modalOpen && !viewId,
    refetchInterval: LIVE_REFRESH_MS,
  });
  const vouchersQuery = list.query;
  const { data: view } = useQuery({
    queryKey: [kind, viewId],
    queryFn: async ({ signal }) => {
      // Enabled only while a voucher is open, so the id is set.
      const res =
        kind === 'receipt'
          ? await treasuryControllerGetReceipt(viewId!, { signal })
          : await treasuryControllerGetPayment(viewId!, { signal });
      return res.data;
    },
    enabled: !!viewId && !modalOpen && !draftEditOpen,
    refetchInterval: viewId && !modalOpen && !draftEditOpen ? LIVE_REFRESH_MS : false,
  });
  const lockDocType = kind === 'receipt' ? 'RECEIPT' : 'PAYMENT';
  const lockStatus = useDocumentLockStatus(
    lockDocType,
    viewId,
    !!viewId && !modalOpen && !draftEditOpen,
  );
  const lockedByOther = !!lockStatus.data?.holder && !lockStatus.data.holder.mine;
  const lockActionTooltip = lockedByOther ? t('common.documentLockActionDisabled') : undefined;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: [kind === 'receipt' ? 'receipts' : 'payments'] });
    void queryClient.invalidateQueries({ queryKey: [kind] });
    void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['purchase-invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['treasury-balances'] });
  };

  // Phase 6: reverse, allocate the remainder (oldest first), cancel an allocation.
  const reverse = useMutation({
    mutationFn: async (v: { id: string; reversalDate: string }) => {
      const reverseFn = kind === 'receipt' ? treasuryControllerReverseReceipt : treasuryControllerReversePayment;
      const res = await reverseFn(v.id, { reversalDate: v.reversalDate }, {
        headers: { ...idemHeaders(), ...documentLockHeaders() },
      });
      return res.data;
    },
    onSuccess: () => {
      api.success(t('treasury.reversed'));
      invalidate();
    },
    onError,
  });
  const allocateRest = useMutation({
    mutationFn: async (id: string) => {
      const allocateFn = kind === 'receipt' ? treasuryControllerAllocateReceipt : treasuryControllerAllocatePayment;
      const res = await allocateFn(id, { auto: true }, {
        headers: { ...idemHeaders(), ...documentLockHeaders() },
      });
      return res.data;
    },
    onSuccess: () => {
      api.success(t('common.saved'));
      invalidate();
    },
    onError,
  });
  const cancelAllocation = useMutation({
    mutationFn: (allocationId: string) =>
      treasuryControllerCancelAllocation(allocationId, {
        headers: { ...idemHeaders(), ...documentLockHeaders() },
      }),
    onSuccess: () => {
      api.success(t('common.done'));
      invalidate();
    },
    onError,
  });
  const postVoucher = useMutation({
    mutationFn: async (id: string) => {
      const postFn = kind === 'receipt' ? treasuryControllerPostReceipt : treasuryControllerPostPayment;
      return (await postFn(id, { headers: idemHeaders() })).data;
    },
    onSuccess: (data) => {
      api.success(t('treasury.posted'));
      queryClient.setQueryData([kind, data.id], data);
      invalidate();
    },
    onError,
  });
  const unpostVoucher = useMutation({
    mutationFn: async (request: { id: string; reason: string }) => {
      const unpostFn = kind === 'receipt' ? treasuryControllerUnpostReceipt : treasuryControllerUnpostPayment;
      return (await unpostFn(request.id, { reason: request.reason }, { headers: idemHeaders() })).data;
    },
    onSuccess: (data) => {
      api.success(t('treasury.unposted'));
      setUnpostId(null);
      setUnpostReason('');
      queryClient.setQueryData([kind, data.id], data);
      setViewId(data.id);
      setAutoStartAmendId(data.id);
      invalidate();
    },
    onError,
  });
  const unpostDialog = (
    <Modal
      open={unpostId !== null}
      title={t('treasury.unpostTitle')}
      okText={t('treasury.unpost')}
      cancelText={t('common.cancel')}
      confirmLoading={unpostVoucher.isPending}
      okButtonProps={{ disabled: unpostReason.trim().length < 3 }}
      onCancel={() => {
        setUnpostId(null);
        setUnpostReason('');
      }}
      onOk={() => {
        if (unpostId && unpostReason.trim().length >= 3) {
          unpostVoucher.mutate({ id: unpostId, reason: unpostReason.trim() });
        }
      }}
    >
      <Input.TextArea
        autoSize={{ minRows: 3, maxRows: 6 }}
        maxLength={500}
        value={unpostReason}
        onChange={(event) => setUnpostReason(event.target.value)}
        placeholder={t('treasury.unpostReason')}
      />
    </Modal>
  );

  const columns = [
    {
      title: kind === 'receipt' ? t('treasury.receiptNo') : t('treasury.paymentNo'),
      key: numberKey,
      sorter: true,
      sortOrder: list.sortOrderOf(numberKey),
      width: 140,
      render: (_: unknown, v: Voucher) => voucherNoOf(v) ?? `#${v.id}`,
    },
    {
      title: t('treasury.date'),
      key: dateKey,
      sorter: true,
      sortOrder: list.sortOrderOf(dateKey),
      width: 110,
      render: (_: unknown, v: Voucher) => formatDate(voucherDateOf(v)),
    },
    {
      title: t('parties.name'),
      render: (_: unknown, v: Voucher) => (v.party ? codeAndName(v.party) : '—'),
    },
    {
      title: t('treasury.cashAccount'),
      render: (_: unknown, v: Voucher) => (v.cashAccount ? codeAndName(v.cashAccount) : '—'),
    },
    {
      title: t('treasury.amount'),
      dataIndex: 'amount',
      key: 'amount',
      sorter: true,
      sortOrder: list.sortOrderOf('amount'),
      width: 120,
      align: 'right' as const, className: 'num',
      render: amountCell,
    },
    { title: t('common.description'), dataIndex: 'description', ellipsis: true },
    {
      title: t('common.status'),
      width: 100,
      render: (_: unknown, v: Voucher) =>
        v.reversedAt ? (
          <Tag color="orange">{t('journal.reversedStatus')}</Tag>
        ) : v.status === 'DRAFT' ? (
          <Tag>{t('journal.draft')}</Tag>
        ) : (
          <Tag color="green">{t('journal.postedStatus')}</Tag>
        ),
    },
    {
      title: t('common.actions'), key: 'actions',
      width: 90,
      render: (_: unknown, v: Voucher) => (
        <Space onClick={(e) => e.stopPropagation()}>
          {canManage && v.status === 'DRAFT' && (
            <EditRowButton
              onClick={() => {
                setAutoStartAmendId(v.id);
                setViewId(v.id);
              }}
            />
          )}
          {canManage && v.status === 'DRAFT' && (
            <Button size="small" onClick={() => postVoucher.mutate(v.id)}>
              {t('treasury.post')}
            </Button>
          )}
          {canUnpost &&
            v.status === 'POSTED' &&
            !v.reversedAt &&
            v._count.allocations === 0 &&
            isFullyUnallocated(v) && (
              <Button size="small" onClick={() => setUnpostId(v.id)}>
                {t('treasury.unpost')}
              </Button>
            )}
          <Button size="small" onClick={() => setViewId(v.id)}>{t('common.view')}</Button>
        </Space>
      ),
    },
  ];

  const voucherTitle = kind === 'receipt' ? t('journal.typeReceipt') : t('journal.typePayment');

  // A new voucher and an existing voucher each open as a full document page.
  if (modalOpen) {
    return (
      <>
      {contextHolder}
      {unpostDialog}
      <VoucherForm
        kind={kind}
        onClose={() => setModalOpen(false)}
        onCreated={() => {
          setModalOpen(false);
          invalidate();
        }}
      />
      </>
    );
  }

  if (viewId) {
    return (
      <>
        {contextHolder}
        {unpostDialog}
        <DocumentLockBanner docType={lockDocType} id={viewId} query={lockStatus} />
        <DocLayout
          title={voucherTitle}
          docNo={(view && voucherNoOf(view)) ?? `#${viewId}`}
          status={view?.status}
          onBack={() => setViewId(null)}
          actions={
            view && (
              <>
                {view.status === 'POSTED' &&
                  !view.reversedAt &&
                  view.party &&
                  // Refunds the other way (receipt from a supplier, payment to a customer) settle no invoice.
                  view.partyType === (kind === 'receipt' ? 'CUSTOMER' : 'SUPPLIER') &&
                  dec(view.unallocatedAmount).gt(0) && (
                  <Tooltip title={lockActionTooltip}>
                    <span>
                      <Button disabled={lockedByOther} loading={allocateRest.isPending} onClick={() => allocateRest.mutate(view.id)}>
                        {t('treasury.allocateRemaining')}
                      </Button>
                    </span>
                  </Tooltip>
                )}
                {canManage && view.status === 'DRAFT' && (
                  <DraftVoucherButton
                    autoStart={autoStartAmendId === view.id}
                    kind={kind}
                    voucher={{
                      id: view.id,
                      date: voucherDateOf(view),
                      amount: view.amount,
                      referenceNo: view.referenceNo,
                      description: view.description,
                      cashAccountId: view.cashAccountId,
                      expenseAccountId: 'expenseAccount' in view ? view.expenseAccount?.id : undefined,
                      costCenterId: view.costCenterId,
                    }}
                    onDone={invalidate}
                    onDialogOpenChange={(open) => {
                      setDraftEditOpen(open);
                      if (open) setAutoStartAmendId(null);
                    }}
                    disabled={lockedByOther}
                    disabledTooltip={lockActionTooltip}
                  />
                )}
                {canManage && view.status === 'DRAFT' && (
                  <Popconfirm title={t('treasury.confirmPost')} onConfirm={() => postVoucher.mutate(view.id)}>
                    <Button type="primary" loading={postVoucher.isPending} disabled={lockedByOther}>
                      {t('treasury.post')}
                    </Button>
                  </Popconfirm>
                )}
                {canUnpost &&
                  view.status === 'POSTED' &&
                  !view.reversedAt &&
                  view.allocations.length === 0 &&
                  isFullyUnallocated(view) && (
                    <Button onClick={() => setUnpostId(view.id)}>{t('treasury.unpost')}</Button>
                  )}
                {view.status === 'POSTED' && !view.reversedAt && (
                  <Tooltip title={lockActionTooltip}>
                    <span>
                      <ReverseButton
                        size="middle"
                        loading={reverse.isPending}
                        disabled={lockedByOther}
                        onReverse={(reversalDate) => reverse.mutate({ id: view.id, reversalDate })}
                      />
                    </span>
                  </Tooltip>
                )}
                <PrintPdfButton path={`/${kind === 'receipt' ? 'receipts' : 'payments'}/${view.id}/pdf`} />
              </>
            )
          }
        >
          {view ? (
            <>
              <DocFields>
                <DocField label={t('treasury.date')}>
                  <DocValue>{formatDate(voucherDateOf(view))}</DocValue>
                </DocField>
                <DocField label={t('parties.name')}>
                  <DocValue>{view.party ? displayName(view.party) : '—'}</DocValue>
                </DocField>
                <DocField label={t('treasury.cashAccount')}>
                  <DocValue>{view.cashAccount ? codeAndName(view.cashAccount) : '—'}</DocValue>
                </DocField>
                {costCenters.enabled && view.costCenterId && (
                  <DocField label={t('costCenters.documentField')}>
                    <DocValue>{costCenters.nameOf(view.costCenterId)}</DocValue>
                  </DocField>
                )}
                <DocField label={t('treasury.amount')}>
                  <DocValue>{amountCell(view.amount)}</DocValue>
                </DocField>
                {view.party && (
                  <DocField label={`${t('treasury.allocated')} / ${t('treasury.unallocated')}`}>
                    <DocValue>
                      {amountCell(view.allocatedAmount)}
                      <span style={{ margin: '0 6px' }}>/</span>
                      {amountCell(view.unallocatedAmount)}
                    </DocValue>
                  </DocField>
                )}
                <DocField label={t('treasury.referenceNo')}>
                  <DocValue>{view.referenceNo || '—'}</DocValue>
                </DocField>
                {view.reversedAt && (
                  <DocField label={t('common.status')}>
                    <DocValue>
                      <Tag color="orange">{t('journal.reversedStatus')}</Tag>
                    </DocValue>
                  </DocField>
                )}
                <DocField label={t('common.description')} wide>
                  <DocValue>{view.description || '—'}</DocValue>
                </DocField>
              </DocFields>
              {(view.allocations?.length ?? 0) > 0 && (
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={view.allocations}
                columns={[
                  {
                    title: t('treasury.documentType'),
                    width: 200,
                    render: (_: unknown, a: TreasuryAllocationDto) =>
                      `${t(`treasury.doc_${a.documentType}`, { defaultValue: a.documentType })} #${a.documentId}`,
                  },
                  { title: t('treasury.amount'), dataIndex: 'amount', width: 120, align: 'right' as const, className: 'num', render: amountCell },
                  {
                    title: t('common.actions'), key: 'actions',
                    render: (_: unknown, a: TreasuryAllocationDto) =>
                      a.cancelledAt ? (
                        <Tag>{t('treasury.cancelled')}</Tag>
                      ) : view.reversedAt ? null : (
                        <Popconfirm
                          disabled={lockedByOther}
                          title={t('treasury.cancelAllocationConfirm')}
                          okText={t('treasury.cancelAllocation')}
                          cancelText={t('common.cancel')}
                          onConfirm={() => cancelAllocation.mutate(a.id)}
                        >
                          <Tooltip title={lockActionTooltip}>
                            <span>
                              <Button size="small" disabled={lockedByOther} loading={cancelAllocation.isPending && cancelAllocation.variables === a.id}>
                                {t('treasury.cancelAllocation')}
                              </Button>
                            </span>
                          </Tooltip>
                        </Popconfirm>
                      ),
                  },
                ]}
               scroll={{ x: 'max-content' }}/>
              )}
            </>
          ) : (
            <div className="doc-section">{t('common.loading')}</div>
          )}
        </DocLayout>
      </>
    );
  }

  return (
    <div>
      {contextHolder}
      {unpostDialog}
      <ListToolbar
        search={list.search}
        onSearch={list.setSearch}
        count={list.total}
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setModalOpen(true)}>
            {kind === 'receipt' ? t('treasury.newReceipt') : t('treasury.newPayment')}
          </Button>
        }
      />
      <ResponsiveTable<Voucher>
        rowKey="id"
        loading={vouchersQuery.isLoading}
        dataSource={list.rows}
        locale={tableLocale(
          vouchersQuery,
          list.search.trim()
            ? t('common.noResults')
            : (
                <EmptyCta
                  description={t(kind === 'receipt' ? 'common.emptyCta.receipt' : 'common.emptyCta.payment')}
                  actionLabel={kind === 'receipt' ? t('treasury.newReceipt') : t('treasury.newPayment')}
                  onClick={() => setModalOpen(true)}
                />
              ),
        )}
        columns={columns}
        size="small"
        pagination={list.pagination}
        onChange={list.onTableChange}
        onRow={(v) => ({ onClick: () => setViewId(v.id), style: { cursor: 'pointer' } })}
        mobileCard={{
          title: (voucher) => voucherNoOf(voucher) ?? `#${voucher.id}`,
          subtitle: (voucher) => (
            <>
              {formatDate(voucherDateOf(voucher))}
              {voucher.party ? ` · ${displayName(voucher.party)}` : ''}
            </>
          ),
          amount: (voucher) => amountCell(voucher.amount),
          status: (voucher) =>
            voucher.reversedAt ? (
              <Tag color="orange">{t('journal.reversedStatus')}</Tag>
            ) : (
              <Tag color="green">{t('journal.postedStatus')}</Tag>
            ),
          meta: (voucher) => [
            ...(voucher.cashAccount ? [<span>{codeAndName(voucher.cashAccount)}</span>] : []),
            ...(voucher.description ? [<span>{voucher.description}</span>] : []),
          ],
          actions: (voucher) => (
            <Space>
              {canManage && !voucher.reversedAt && isFullyUnallocated(voucher) && (
                  <EditRowButton
                    onClick={() => {
                      setAutoStartAmendId(voucher.id);
                      setViewId(voucher.id);
                    }}
                  />
                )}
              <Button size="small" onClick={() => setViewId(voucher.id)}>
                {t('common.view')}
              </Button>
            </Space>
          ),
        }}
      />
    </div>
  );
}

function ReceiptsTab() {
  return <VouchersTab kind="receipt" />;
}
function PaymentsTab() {
  return <VouchersTab kind="payment" />;
}

// ------------------------------------------------------------- voucher modal

function VoucherForm({
  kind,
  onClose,
  onCreated,
}: {
  kind: 'receipt' | 'payment';
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const { can, me, companyId } = useAuth();
  const queryClient = useQueryClient();
  const [apiMessage, contextHolder] = message.useMessage();
  const [voucherDate, setVoucherDate] = useState<Dayjs>(dayjs());
  const [partyType, setPartyType] = useState<'CUSTOMER' | 'SUPPLIER'>('CUSTOMER');
  const [partyId, setPartyId] = useState<string | undefined>();
  const [quickCreateParty, setQuickCreateParty] = useState<string | null>(null);
  const [cashAccountId, setCashAccountId] = useState<string | undefined>();
  const [amount, setAmount] = useState<string | null>(null);
  const [referenceNo, setReferenceNo] = useState('');
  const [description, setDescription] = useState('');
  // ADR-037: a cheque voucher posts on the cheques account and opens a cheque to follow up.
  const [method, setMethod] = useState<'CASH' | 'CHEQUE'>('CASH');
  const [chequeNo, setChequeNo] = useState('');
  const [bankName, setBankName] = useState('');
  const [dueDate, setDueDate] = useState<Dayjs | null>(null);
  const byCheque = method === 'CHEQUE';
  // A received cheque sits in "cheques under collection" until deposited, so it takes no cash account.
  const needsCashAccount = !(byCheque && kind === 'receipt');
  const [allocations, setAllocations] = useState<{ documentId: string; amount: string | null }[]>([]);
  const [autoAllocate, setAutoAllocate] = useState(false);
  const costCenters = useCostCenters();
  const [costCenterId, setCostCenterId] = useState<string | undefined>();
  // One key per opened form: a double-click or retry replays, never posts twice.
  const [idemKey, setIdemKey] = useState<string>(() => crypto.randomUUID());

  const lookups = useTreasuryLookups();

  // The party picker searches on the server (ADR-022 §8); a chosen party stays labelled.
  const parties = useRemoteOptions<Party>({
    key: ['parties', 'pick-voucher', partyType],
    fetch: (q, signal) => pickParties(partyType, q, signal),
  });
  const [restoredPartyOption, setRestoredPartyOption] = useState<{ value: string; label: string }>();
  const [restoredCashAccountOption, setRestoredCashAccountOption] = useState<{ value: string; label: string }>();
  const partyOptions = parties.withSelected([partyId]).map((p) => ({ value: p.id, label: codeAndName(p) }));
  if (restoredPartyOption && !partyOptions.some((option) => option.value === restoredPartyOption.value)) {
    partyOptions.push(restoredPartyOption);
  }
  const partyOption = partyOptions.find((option) => option.value === partyId) ?? null;
  const cashAccountOptions = [...(byCheque ? lookups.bankAccounts : lookups.cashAccounts)];
  if (
    restoredCashAccountOption &&
    restoredCashAccountOption.value === cashAccountId &&
    !cashAccountOptions.some((option) => option.value === restoredCashAccountOption.value)
  ) {
    cashAccountOptions.push(restoredCashAccountOption);
  }
  const cashAccountLabel =
    cashAccountOptions.find((option) => option.value === cashAccountId)?.label ?? null;
  const draftValue: VoucherEntryDraft = {
    idemKey,
    voucherDate: voucherDate.format('YYYY-MM-DD'),
    partyType,
    partyId: partyId ?? null,
    partyOption,
    cashAccountId: cashAccountId ?? null,
    cashAccountLabel,
    amount,
    referenceNo,
    description,
    method,
    chequeNo,
    bankName,
    dueDate: dueDate?.format('YYYY-MM-DD') ?? null,
    allocations,
    autoAllocate,
    costCenterId: costCenterId ?? null,
  };
  const initialDraft = useRef<VoucherEntryDraft | null>(null);
  initialDraft.current ??= draftValue;
  const businessValue = (draft: VoucherEntryDraft) => ({
    voucherDate: draft.voucherDate,
    partyType: draft.partyType,
    partyId: draft.partyId,
    cashAccountId: draft.cashAccountId,
    amount: draft.amount,
    referenceNo: draft.referenceNo,
    description: draft.description,
    method: draft.method,
    chequeNo: draft.chequeNo,
    bankName: draft.bankName,
    dueDate: draft.dueDate,
    allocations: draft.allocations,
    autoAllocate: draft.autoAllocate,
    costCenterId: draft.costCenterId,
  });
  const { clear: clearEntryDraft, confirmLeave } = useEntryDraft({
    scope: {
      userId: me?.user.id,
      tenantId: me?.currentTenant?.tenantId,
      companyId,
      screenKey: kind === 'receipt' ? 'receipt:new' : 'payment:new',
    },
    value: draftValue,
    initialValue: initialDraft.current,
    dirtyValue: businessValue(draftValue),
    initialDirtyValue: businessValue(initialDraft.current),
    onRestore: (draft) => {
      setIdemKey(draft.idemKey || crypto.randomUUID());
      setVoucherDate(dayjs(draft.voucherDate));
      setPartyType(draft.partyType);
      setPartyId(draft.partyId ?? undefined);
      setRestoredPartyOption(draft.partyOption ?? undefined);
      setCashAccountId(draft.cashAccountId ?? undefined);
      setRestoredCashAccountOption(
        draft.cashAccountId && draft.cashAccountLabel
          ? { value: draft.cashAccountId, label: draft.cashAccountLabel }
          : undefined,
      );
      setAmount(draft.amount);
      setReferenceNo(draft.referenceNo);
      setDescription(draft.description);
      setMethod(draft.method);
      setChequeNo(draft.chequeNo);
      setBankName(draft.bankName);
      setDueDate(draft.dueDate ? dayjs(draft.dueDate) : null);
      setAllocations(draft.allocations);
      setAutoAllocate(draft.autoAllocate);
      setCostCenterId(draft.costCenterId ?? undefined);
    },
  });

  // Open invoices for allocations: every open credit invoice of the party, oldest
  // first (the server's order), so a party with more than one page still gets all
  // of them. The automatic allocation covers the same invoices on the server.
  const { data: salesInvoices } = useQuery({
    queryKey: ['sales-invoices', 'open', partyId],
    queryFn: ({ signal }) =>
      fetchAllOpenInvoices(
        (page, s) =>
          listSalesInvoices(
            { customerId: partyId!, open: 'true', sort: 'invoiceDate', page, pageSize: OPEN_INVOICE_PAGE_SIZE },
            { signal: s },
          ).then((r) => r.data),
        signal,
      ),
    enabled: kind === 'receipt' && !!partyId && partyType === 'CUSTOMER',
  });
  // The supplier's open credit invoices, same shape as the customer's above.
  const { data: purchaseInvoices } = useQuery({
    queryKey: ['purchase-invoices', 'open', partyId],
    queryFn: ({ signal }) =>
      fetchAllOpenInvoices(
        (page, s) =>
          listPurchaseInvoices(
            { supplierId: partyId!, open: 'true', sort: 'invoiceDate', page, pageSize: OPEN_INVOICE_PAGE_SIZE },
            { signal: s },
          ).then((r) => r.data),
        signal,
      ),
    enabled: kind === 'payment' && !!partyId && partyType === 'SUPPLIER',
  });

  const openInvoices = useMemo((): OpenInvoice[] => {
    // Only a receipt from a customer or a payment to a supplier settles invoices;
    // a refund the other way raises the balance instead (ADR-004).
    if (!partyId || partyType !== (kind === 'receipt' ? 'CUSTOMER' : 'SUPPLIER')) return [];
    const isOpen = (i: OpenInvoice) => i.paymentType === 'CREDIT' && dec(i.outstanding).gt(0);
    if (kind === 'receipt') return (salesInvoices ?? []).filter((i) => i.customerId === partyId && isOpen(i));
    return (purchaseInvoices ?? []).filter((i) => i.supplierId === partyId && isOpen(i));
  }, [kind, salesInvoices, purchaseInvoices, partyId, partyType]);

  const invoiceOptions = openInvoices.map((i) => ({
    value: i.id,
    label: `${i.invoiceNo ?? `#${i.id}`} — ${t('treasury.remaining', { amount: formatAmount(i.outstanding) })}`,
  }));

  const docType = kind === 'receipt' ? 'SALES_INVOICE' : 'PURCHASE_INVOICE';

  const create = useMutation({
    mutationFn: async () => {
      // trySave blocks the save until party, cash account and amount are set, so they are present here.
      const body = {
        partyType,
        partyId: partyId!,
        costCenterId: costCenterId || undefined,
        amount: amount!,
        referenceNo: referenceNo || undefined,
        description: description || undefined,
        cheque: byCheque
          ? { chequeNo: chequeNo.trim(), bankName: kind === 'receipt' ? bankName.trim() : undefined, dueDate: dueDate!.format('YYYY-MM-DD') }
          : undefined,
        allocations: allocations.flatMap((a): AllocationDto[] =>
          a.documentId && a.amount && dec(a.amount).gt(0)
            ? [{ documentType: docType, documentId: a.documentId, amount: a.amount }]
            : [],
        ),
        // Only while the allocation section is shown: a refund the other way takes none.
        autoAllocate:
          autoAllocate && openInvoices.length > 0 && !allocations.some((a) => a.documentId) ? true : undefined,
      };
      const headers = { headers: { 'Idempotency-Key': idemKey } };
      const date = voucherDate.format('YYYY-MM-DD');
      const res =
        kind === 'receipt'
          ? await treasuryControllerCreateReceipt(
              { receiptDate: date, cashAccountId: needsCashAccount ? cashAccountId : undefined, ...body },
              headers,
            )
          : await treasuryControllerCreatePayment({ paymentDate: date, cashAccountId: cashAccountId!, ...body }, headers);
      return res.data;
    },
    onSuccess: () => {
      apiMessage.success(t('common.saved'));
      clearEntryDraft();
      onCreated();
    },
    onError: (err) =>
      void apiMessage.error(apiErrorText(t, err)),
  });

  // Save stays enabled: a save attempt with gaps marks the missing fields instead.
  const [tried, setTried] = useState(false);
  const missing = {
    party: !partyId,
    chequeNo: byCheque && !chequeNo.trim(),
    bankName: byCheque && kind === 'receipt' && !bankName.trim(),
    dueDate: byCheque && !dueDate,
    cashAccount: needsCashAccount && !cashAccountId,
    amount: !dec(amount).gt(0),
  };
  const trySave = () => {
    if (create.isPending) return;
    const firstMissing = (['party', 'chequeNo', 'bankName', 'dueDate', 'cashAccount', 'amount'] as const).find(
      (k) => missing[k],
    );
    if (firstMissing) {
      setTried(true);
      focusNamedField(firstMissing);
      return;
    }
    create.mutate();
  };
  useDocShortcuts({ onSave: trySave });
  const requiredError = (gap: boolean) => (tried && gap ? t('common.requiredField') : undefined);
  const allocatedSum = sum(allocations.map((a) => a.amount));

  return (
    <>
    <DocLayout
      title={kind === 'receipt' ? t('treasury.newReceipt') : t('treasury.newPayment')}
      onBack={() => confirmLeave(onClose)}
      actions={
        <Button type="primary" icon={<SaveOutlined />} loading={create.isPending} onClick={trySave}>
          {t('common.save')}
          <span className="doc-kbd">Ctrl+S</span>
        </Button>
      }
    >
      {contextHolder}
      <EnterNav autoFocusWhen>
      <DocFields>
        <DocField label={t('treasury.date')}>
          <DatePicker value={voucherDate} onChange={(d) => d && setVoucherDate(d)} />
        </DocField>
        <DocField
          field="partyType"
          label={t('parties.type')}
          onKeyDown={enterTo(() => focusNamedField('party'))}
        >
          {/* Arrow keys switch between the two options (native radio group). */}
          <Radio.Group
            name="partyType"
            optionType="button"
            buttonStyle="solid"
            value={partyType}
            onChange={(e) => {
              setPartyType(e.target.value);
              setPartyId(undefined);
              setAllocations([]);
              setAutoAllocate(false);
            }}
            options={[
              { value: 'CUSTOMER', label: t('parties.type_CUSTOMER') },
              { value: 'SUPPLIER', label: t('parties.type_SUPPLIER') },
            ]}
          />
        </DocField>
        <DocField field="party" label={t('parties.name')} required error={requiredError(missing.party)}>
          <GridSelect
            status={requiredError(missing.party) ? 'error' : undefined}
            options={partyOptions}
            onRemoteSearch={parties.onSearch}
            onOpen={parties.onOpen}
            searching={parties.pending}
            value={partyId}
            onChange={(v) => {
              setPartyId(v);
              setAllocations([]);
              setAutoAllocate(false);
            }}
            onCreateNew={
              can(PERMISSIONS.PARTIES_MANAGE) ? (text) => setQuickCreateParty(text) : undefined
            }
            createNewLabel={t('parties.new')}
          />
        </DocField>
        <DocField field="method" label={t('cheques.method')}>
          <GridSelect
            options={[
              { value: 'CASH', label: t('cheques.cash') },
              { value: 'CHEQUE', label: t('cheques.cheque') },
            ]}
            value={method}
            onChange={(v) => {
              setMethod(v === 'CHEQUE' ? 'CHEQUE' : 'CASH');
              setCashAccountId(undefined);
            }}
          />
        </DocField>
        {byCheque && (
          <DocField field="chequeNo" label={t('cheques.chequeNo')} required error={requiredError(missing.chequeNo)}>
            <Input
              value={chequeNo}
              maxLength={50}
              status={requiredError(missing.chequeNo) ? 'error' : undefined}
              onChange={(e) => setChequeNo(e.target.value)}
            />
          </DocField>
        )}
        {byCheque && kind === 'receipt' && (
          <DocField field="bankName" label={t('cheques.bankName')} required error={requiredError(missing.bankName)}>
            <Input
              value={bankName}
              maxLength={191}
              status={requiredError(missing.bankName) ? 'error' : undefined}
              onChange={(e) => setBankName(e.target.value)}
            />
          </DocField>
        )}
        {byCheque && (
          <DocField field="dueDate" label={t('cheques.dueDate')} required error={requiredError(missing.dueDate)}>
            <DatePicker
              value={dueDate}
              status={requiredError(missing.dueDate) ? 'error' : undefined}
              onChange={(d) => setDueDate(d)}
            />
          </DocField>
        )}
        {needsCashAccount && (
          <DocField
            field="cashAccount"
            label={byCheque ? t('cheques.drawnOn') : t('treasury.cashAccount')}
            required
            error={requiredError(missing.cashAccount)}
          >
            <GridSelect
                status={requiredError(missing.cashAccount) ? 'error' : undefined}
              options={cashAccountOptions}
              onOpen={() => refetchIfOlderThan(lookups.accountsQuery, PICKER_FRESH_MS)}
              value={cashAccountId}
              onChange={setCashAccountId}
            />
          </DocField>
        )}
        {costCenters.enabled && (
          <DocField field="costCenter" label={<CostCenterLabel />}>
            <CostCenterSelect
              rows={costCenters.rows}
              value={costCenterId}
              onChange={setCostCenterId}
            />
          </DocField>
        )}
        <DocField field="amount" label={t('treasury.amount')} required error={requiredError(missing.amount)}>
          <InputNumber<string>
            className="doc-amount"
            stringMode
            min="0"
            status={requiredError(missing.amount) ? 'error' : undefined}
            value={amount}
            onChange={(v) => setAmount(v)}
          />
        </DocField>
        <DocField label={t('treasury.referenceNo')}>
          <Input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} maxLength={100} />
        </DocField>
        <DocField label={t('common.description')} wide>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </DocField>
      </DocFields>

      {partyId && openInvoices.length > 0 && (
        <>
          <div className="doc-subbar">
            <span className="doc-subbar-title">{t('treasury.allocations')}</span>
            <Checkbox
              checked={autoAllocate}
              disabled={allocations.some((a) => a.documentId)}
              onChange={(e) => setAutoAllocate(e.target.checked)}
            >
              {t('treasury.autoAllocate')}
            </Checkbox>
            <span>{t('treasury.openInvoicesCount', { count: openInvoices.length })}</span>
            <span className="doc-subbar-total">
              {t('treasury.allocated')}: {amountCell(allocatedSum)}
              {dec(amount).gt(0) && (
                <>
                  {' / '}
                  {amountCell(amount)}
                </>
              )}
            </span>
          </div>
          <Table
            rowKey={(_r, i) => String(i)}
            size="small"
            pagination={false}
            dataSource={allocations.length ? allocations : [{ documentId: '', amount: null }]}
            columns={[
              {
                title: t('treasury.invoice'),
                render: (_: unknown, _a: { documentId: string; amount: string | null }, idx: number) => (
                  <GridSelect
                    style={{ width: '100%' }}
                    placeholder={t('treasury.selectInvoice')}
                    options={invoiceOptions}
                    value={allocations[idx]?.documentId || undefined}
                    onChange={(v) =>
                      setAllocations((rows) => {
                        const next = [...rows];
                        next[idx] = { ...next[idx], documentId: v };
                        return next;
                      })
                    }
                  />
                ),
              },
              {
                title: t('treasury.amount'),
                width: 140,
                render: (_: unknown, _a: { documentId: string; amount: string | null }, idx: number) => (
                  <InputNumber<string>
                    stringMode
                    min="0"
                    style={{ width: '100%' }}
                    value={allocations[idx]?.amount ?? null}
                    onChange={(v) =>
                      setAllocations((rows) => {
                        const next = [...rows];
                        next[idx] = { ...next[idx], amount: v };
                        return next;
                      })
                    }
                  />
                ),
              },
              {
                title: t('common.actions'), key: 'actions',
                width: 50,
                render: (_: unknown, _a: unknown, idx: number) => (
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<PlusOutlined rotate={45} />}
                    onClick={() => setAllocations((rows) => rows.filter((_, i) => i !== idx))}
                  />
                ),
              },
            ]}
           scroll={{ x: 'max-content' }}/>
          <div className="doc-section">
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() => setAllocations((rows) => [...rows, { documentId: '', amount: null }])}
            >
              {t('treasury.addAllocation')}
            </Button>
          </div>
        </>
      )}
      </EnterNav>
    </DocLayout>
    <PartyFormDialog
      open={quickCreateParty !== null}
      initialValues={quickCreateParty !== null ? { nameAr: quickCreateParty, partyType } : undefined}
      lockPartyType
      onCancel={() => {
        setQuickCreateParty(null);
        requestAnimationFrame(() => focusNamedField('party'));
      }}
      onSaved={(created) => {
        parties.remember([created]);
        setPartyId(created.id);
        void queryClient.invalidateQueries({ queryKey: ['parties'] });
        setAllocations([]);
        setAutoAllocate(false);
        setQuickCreateParty(null);
        requestAnimationFrame(() => focusNamedField('party'));
      }}
    />
    </>
  );
}
