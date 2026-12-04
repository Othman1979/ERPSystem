import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  PrinterOutlined,
  SaveOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Dropdown,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import { DatePicker } from '../components/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { PERMISSIONS } from '../auth/permissions';
import { useEntryDraft } from '../hooks/useEntryDraft';
import { useDocumentLock } from '../hooks/useDocumentLock';
import { useDocumentLockStatus } from '../hooks/useDocumentLockStatus';
import { DocumentLockBanner } from '../components/DocumentLockBanner';
import { EditRowButton } from '../components/EditRowButton';
import { AccountFormDialog } from '../components/AccountFormDialog';
import { PartyFormDialog } from '../components/PartyFormDialog';
import {
  emptyLine,
  JournalLinesGrid,
  partyFields,
  type JournalLineDraft,
} from '../components/JournalLinesGrid';
import {
  costCenterRulesByAccount,
  firstLineProblem,
  lineProblemText,
  type PartyNeed,
} from '../components/journalLineChecks';
import { usePartyColumn } from '../components/usePartyColumn';
import {
  partyLabelFromDraft,
  partyOptionsWithDraftLabels,
  type JournalDraftPartyLabels,
} from '../components/journalPartyLabels';
import { costCenterOptions, useCostCenters } from '../hooks/useCostCenters';
import { ACCOUNTS_QUERY_KEY, selectPostable, useAccounts, type AccountRow } from '../hooks/useAccounts';
import {
  ApiError,
  journalControllerCreateDraft,
  journalControllerDeleteDraft,
  journalControllerGet,
  journalControllerList,
  journalControllerListVoucherKinds,
  journalControllerPost,
  journalControllerReverse,
  journalControllerUnpost,
  journalControllerUpdateDraft,
  type JournalControllerListSort,
  type JournalControllerListStatus,
  type JournalControllerListVoucherType,
  type JournalEntryDetailDto,
  type JournalEntryLineDto,
  type JournalEntryListItemDto,
  type JournalVoucherKindDto,
  type JournalVoucherType,
} from '@erp/api-client';
import { idemHeaders } from '../idempotency';
import { useNewFromUrl } from '../useNewFromUrl';
import {
  enterTo,
  focusCellEl,
  focusFirstGridCell,
  focusNamedField,
  GridSelect,
} from '../components/GridSelect';
import { PageHeader } from '../components/PageHeader';
import { EmptyCta } from '../components/EmptyCta';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { queryErrorMessage, tableLocale } from '../components/QueryState';
import { ListToolbar } from '../components/ListToolbar';
import { usePagedQuery } from '../hooks/usePagedQuery';
import { LIVE_REFRESH_MS, PICKER_FRESH_MS, refetchIfOlderThan } from '../liveRefresh';
import { DocField, DocFields, DocLayout, DocValue, useDocShortcuts } from '../components/DocLayout';
import { codeAndName, displayName } from '../i18n/displayName';
import { entryDescription } from '../i18n/entryDescription';
import { formatDate } from '../format/date';
import { Num } from '../components/Num';
import { amountCell, amountOrBlankCell } from '../format/cells';
import { formatMoney } from '../format/number';
import { apiErrorText } from '../api/errors';

type JournalEntry = JournalEntryDetailDto;

interface JournalEntryDraft {
  entryDate: string;
  voucherType: VoucherType;
  voucherKindId: string | null;
  description: string;
  lines: JournalLineDraft[];
  accountLabels: Record<string, string>;
  partyLabels: JournalDraftPartyLabels;
}

/** A line of a draft that has its account chosen (the lines the API receives). */
type FilledLine = JournalLineDraft & { accountId: string };

function filledLines(lines: JournalLineDraft[]): FilledLine[] {
  return lines.filter((l): l is FilledLine => !!l.accountId);
}

/** Only manual entries reverse here; document entries reverse through their document. */
const REVERSIBLE_HERE = new Set(['MANUAL_JOURNAL', 'OPENING_ENTRY']);

const VOUCHER_TYPES = ['JOURNAL', 'RECEIPT_VOUCHER', 'PAYMENT_VOUCHER'] as const;
type VoucherType = JournalVoucherType;

const VOUCHER_TYPE_LABEL: Record<VoucherType, string> = {
  JOURNAL: 'journal.typeJournal',
  RECEIPT_VOUCHER: 'journal.typeReceipt',
  PAYMENT_VOUCHER: 'journal.typePayment',
};

const VOUCHER_TAG_COLOR: Record<VoucherType, string> = {
  JOURNAL: 'default',
  RECEIPT_VOUCHER: 'blue',
  PAYMENT_VOUCHER: 'orange',
};

function VoucherTag({ type }: { type?: VoucherType }) {
  const { t } = useTranslation();
  const vt = type ?? 'JOURNAL';
  return <Tag color={VOUCHER_TAG_COLOR[vt]}>{t(VOUCHER_TYPE_LABEL[vt])}</Tag>;
}

function EntryVoucherTag({
  entry,
}: {
  entry: { voucherType?: VoucherType; voucherKind?: Pick<JournalVoucherKindDto, 'nameAr' | 'nameEn'> | null };
}) {
  return entry.voucherKind
    ? <Tag color="purple">{displayName(entry.voucherKind)}</Tag>
    : <VoucherTag type={entry.voucherType} />;
}

export function JournalPage() {
  const { t } = useTranslation();
  const { can, me, companyId } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState<JournalControllerListStatus | undefined>(
    () => (searchParams.get('status') === 'DRAFT' ? 'DRAFT' : undefined),
  );
  const [typeFilter, setTypeFilter] = useState<string | undefined>(undefined);
  const [screen, setScreen] = useState<'list' | 'entry'>('list');
  const [entryId, setEntryId] = useState<string | null>(null); // null → new entry
  const [reverseTarget, setReverseTarget] = useState<JournalEntry | null>(null);
  const [amendTarget, setAmendTarget] = useState<JournalEntry | null>(null);
  const [unpostTarget, setUnpostTarget] = useState<string | null>(null);
  const [unpostReason, setUnpostReason] = useState('');
  const [draftEditRequestedId, setDraftEditRequestedId] = useState<string | null>(null);
  const draftEditStartedId = useRef<string | null>(null);
  const draftRefreshStartedId = useRef<string | null>(null);
  const [draftFreshReady, setDraftFreshReady] = useState(true);
  const editLock = useDocumentLock('JOURNAL_ENTRY', amendTarget?.id, !!amendTarget);
  const [reverseDate, setReverseDate] = useState<Dayjs | null>(null);
  const [apiMessage, contextHolder] = message.useMessage();
  useEffect(() => {
    if (!amendTarget) return;
    if (editLock.state.status === 'held') {
      const id = amendTarget.id;
      if (draftRefreshStartedId.current === id) return;
      draftRefreshStartedId.current = id;
      void journalControllerGet(id)
        .then(({ data }) => {
          if (draftRefreshStartedId.current !== id) return;
          setAmendTarget(data);
          setNewDate(dayjs(data.entryDate.slice(0, 10)));
          setNewVoucherType(data.voucherType ?? 'JOURNAL');
          setNewVoucherKindId(data.voucherKind?.id ?? null);
          setNewDescription(data.description ?? '');
          setLines(
            data.lines.map((line, index) => ({
              key: index + 1,
              accountId: line.accountId,
              debit: line.debit,
              credit: line.credit,
              description: line.description ?? undefined,
              partyId: line.partyId ?? undefined,
              partyType: line.partyType ?? undefined,
              costCenterId: line.costCenterId ?? undefined,
            })),
          );
          setDraftFreshReady(true);
        })
        .catch(() => apiMessage.error(t('errors.INTERNAL')));
      return;
    }
    if (editLock.state.status !== 'locked') return;
    setEntryId(amendTarget.id);
    setAmendTarget(null);
  }, [amendTarget, apiMessage, editLock.state, t]);

  // ---- new-entry form state ----
  const [newDate, setNewDate] = useState<Dayjs>(dayjs());
  const [newVoucherType, setNewVoucherType] = useState<VoucherType>('JOURNAL');
  const [newVoucherKindId, setNewVoucherKindId] = useState<string | null>(null);
  const [newDescription, setNewDescription] = useState('');
  const [lines, setLines] = useState<JournalLineDraft[]>([emptyLine(1), emptyLine(2)]);
  const [restoredAccountLabels, setRestoredAccountLabels] = useState<Record<string, string>>({});
  const [restoredPartyLabels, setRestoredPartyLabels] = useState<JournalDraftPartyLabels>({});
  // Row whose party cell is marked empty after the check before saving.
  const [missingParty, setMissingParty] = useState<number | null>(null);
  // Row whose cost centre cell is marked after the check before saving.
  const [missingCentre, setMissingCentre] = useState<number | null>(null);
  const [gridFocus, setGridFocus] = useState(0);
  const [quickCreate, setQuickCreate] = useState<
    | { kind: 'account'; lineKey: number; row: number; typedText: string }
    | { kind: 'party'; lineKey: number; row: number; need: PartyNeed; typedText: string }
    | null
  >(null);

  // Server-paged (ADR-022): search (entry number, description), filters, sort and page go to the API.
  const list = usePagedQuery<
    JournalEntryListItemDto,
    { status?: JournalControllerListStatus; voucherType?: JournalControllerListVoucherType; voucherKindId?: string },
    JournalControllerListSort
  >({
    key: ['journal-entries', 'list'],
    filters: {
      status: statusFilter,
      voucherType: typeFilter && !typeFilter.startsWith('KIND:') ? typeFilter as JournalControllerListVoucherType : undefined,
      voucherKindId: typeFilter?.startsWith('KIND:') ? typeFilter.slice(5) : undefined,
    },
    defaultSort: '-entryDate',
    fetch: (params, signal) => journalControllerList(params, { signal }).then((r) => r.data),
    enabled: screen === 'list',
    refetchInterval: LIVE_REFRESH_MS,
  });

  const accountsQuery = useAccounts();
  const voucherKindsQuery = useQuery({
    queryKey: ['journal-voucher-kinds'],
    queryFn: ({ signal }) => journalControllerListVoucherKinds({ signal }).then((res) => res.data),
    staleTime: PICKER_FRESH_MS,
  });
  const voucherKinds = voucherKindsQuery.data ?? [];
  const customVoucherKinds = voucherKinds.filter((kind) => !kind.isSystem && kind.id);
  const activeVoucherKinds = voucherKinds.filter((kind) => kind.isActive && !kind.isSystem && kind.id);
  const { data: accounts } = accountsQuery;
  const centres = useCostCenters();

  const accountOptions = selectPostable(accounts ?? []).map((a) => ({ value: a.id, label: codeAndName(a) }));
  for (const [id, label] of Object.entries(restoredAccountLabels)) {
    if (!accountOptions.some((option) => option.value === id)) accountOptions.push({ value: id, label });
  }
  // Cost centres (ADR-024 §1) only while the company has them on: the column and the check.
  const costCenterColumn = centres.enabled
    ? {
        options: costCenterOptions(centres.rows, lines.map((l) => l.costCenterId)),
        ...costCenterRulesByAccount(accounts),
      }
    : undefined;
  const centreRules = centres.enabled
    ? { enabled: true, ...costCenterRulesByAccount(accounts) }
    : undefined;

  const { data: detail, isLoading: detailLoading } = useQuery({
    queryKey: ['journal-entry', entryId],
    queryFn: ({ signal }) => journalControllerGet(entryId!, { signal }).then((r) => r.data),
    enabled: screen === 'entry' && !!entryId,
    refetchInterval: screen === 'entry' && !!entryId && !amendTarget ? LIVE_REFRESH_MS : false,
  });
  const lockStatus = useDocumentLockStatus(
    'JOURNAL_ENTRY',
    entryId,
    screen === 'entry' && !!entryId && !amendTarget,
  );
  const lockHolder = lockStatus.data?.holder;
  const lockedByOther = !!lockHolder && !lockHolder.mine;
  const lockActionTooltip = lockedByOther ? t('common.documentLockActionDisabled') : undefined;

  // The picker and labels follow the lines on screen: the draft's, or a saved entry's.
  const { partyColumn, partyName, rules: partyRules, rememberParty } = usePartyColumn(accounts, {
    shownPartyIds: entryId ? (detail?.lines ?? []).map((l) => l.partyId) : lines.map((l) => l.partyId),
    enabled: screen === 'entry' && !entryId,
  });
  const partyColumnWithDraftLabels = {
    ...partyColumn,
    options: partyOptionsWithDraftLabels(partyColumn.options, restoredPartyLabels),
  };
  const initialEntryDraft = useRef<JournalEntryDraft>({
    entryDate: newDate.format('YYYY-MM-DD'),
    voucherType: 'JOURNAL',
    voucherKindId: null,
    description: '',
    lines: [emptyLine(1), emptyLine(2)],
    accountLabels: {},
    partyLabels: {},
  });
  const entryDraftValue: JournalEntryDraft = {
    entryDate: newDate.format('YYYY-MM-DD'),
    voucherType: newVoucherType,
    voucherKindId: newVoucherKindId,
    description: newDescription,
    lines,
    accountLabels: Object.fromEntries(
      lines.flatMap((line) => {
        const account = (accounts ?? []).find((row) => row.id === line.accountId);
        return account ? [[account.id, codeAndName(account)]] : line.accountId && restoredAccountLabels[line.accountId]
          ? [[line.accountId, restoredAccountLabels[line.accountId]]]
          : [];
      }),
    ),
    partyLabels: Object.fromEntries(
      lines.flatMap((line) => {
        const label = partyName(line.partyId) ?? partyLabelFromDraft(restoredPartyLabels, line.partyId);
        if (!line.partyId || !label) return [];
        const need = line.accountId ? partyColumn.kindByAccount.get(line.accountId) : undefined;
        const restored = restoredPartyLabels[line.partyId];
        const partyType =
          need === 'CUSTOMER' || need === 'SUPPLIER'
            ? need
            : partyColumn.sideOf?.(line.partyId) ??
              (typeof restored === 'string' ? undefined : restored?.partyType);
        return partyType ? [[line.partyId, { label, partyType }]] : [];
      }),
    ),
  };
  const { clear: clearEntryDraft, confirmLeave } = useEntryDraft({
    scope: {
      userId: me?.user.id,
      tenantId: me?.currentTenant?.tenantId,
      companyId,
      screenKey: 'journal:new',
    },
    value: entryDraftValue,
    initialValue: initialEntryDraft.current,
    enabled: screen === 'entry' && !entryId && !amendTarget,
    onRestore: (draft) => {
      setNewDate(dayjs(draft.entryDate));
      setNewVoucherType(draft.voucherType);
      setNewVoucherKindId(draft.voucherKindId ?? null);
      setNewDescription(draft.description);
      setLines(draft.lines);
      setRestoredAccountLabels(draft.accountLabels);
      setRestoredPartyLabels(draft.partyLabels);
    },
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['journal-entries'] });
    void queryClient.invalidateQueries({ queryKey: ['journal-entry'] });
  };
  // The API names the refused line in `details.line` (PostingService.validateLines,
  // the party checks): say which one. `rowOf` maps it to the row on screen.
  const errorText = (err: unknown, rowOf?: (line: number) => number | undefined): string => {
    if (!(err instanceof ApiError)) return t('errors.INTERNAL');
    const text = apiErrorText(t, err);
    const line = err.details?.line;
    return typeof line === 'number' ? t('journal.lineError', { line: rowOf?.(line) ?? line, error: text }) : text;
  };
  const onError = (err: unknown) => void apiMessage.error(errorText(err));

  const openNew = (voucherType: VoucherType = 'JOURNAL', voucherKindId: string | null = null) => {
    const date = dayjs();
    const initialLines = [emptyLine(1), emptyLine(2)];
    initialEntryDraft.current = {
      entryDate: date.format('YYYY-MM-DD'),
      voucherType,
      voucherKindId,
      description: '',
      lines: initialLines,
      accountLabels: {},
      partyLabels: {},
    };
    setEntryId(null);
    setAmendTarget(null);
    setDraftEditRequestedId(null);
    draftEditStartedId.current = null;
    draftRefreshStartedId.current = null;
    setNewDate(date);
    setNewVoucherType(voucherType);
    setNewVoucherKindId(voucherKindId);
    setNewDescription('');
    setLines(initialLines);
    setRestoredAccountLabels({});
    setRestoredPartyLabels({});
    setMissingParty(null);
    setMissingCentre(null);
    setGridFocus((g) => g + 1);
    setScreen('entry');
  };
  useNewFromUrl(() => openNew('JOURNAL'));

  const openEntry = (id: string) => {
    setDraftEditRequestedId(null);
    draftEditStartedId.current = null;
    draftRefreshStartedId.current = null;
    setEntryId(id);
    setScreen('entry');
  };

  const requestDraftEdit = (id: string) => {
    draftEditStartedId.current = null;
    setDraftEditRequestedId(id);
    setEntryId(id);
    setScreen('entry');
  };

  const backToList = () => {
    setScreen('list');
    setEntryId(null);
    setAmendTarget(null);
    setDraftEditRequestedId(null);
    draftEditStartedId.current = null;
    draftRefreshStartedId.current = null;
  };

  const startAmend = useCallback((e: JournalEntry) => {
    setAmendTarget(e);
    draftRefreshStartedId.current = null;
    setDraftFreshReady(false);
    // The API's date is midnight UTC: take the calendar day, not the local instant.
    setNewDate(dayjs(e.entryDate.slice(0, 10)));
    setNewVoucherType(e.voucherType ?? 'JOURNAL');
    setNewVoucherKindId(e.voucherKind?.id ?? null);
    setNewDescription(e.description ?? '');
    setLines(
      e.lines.map((l, i) => ({
        key: i + 1,
        accountId: l.accountId,
        debit: l.debit,
        credit: l.credit,
        description: l.description ?? undefined,
        partyId: l.partyId ?? undefined,
        partyType: l.partyType ?? undefined,
        costCenterId: l.costCenterId ?? undefined,
      })),
    );
    setMissingParty(null);
    setMissingCentre(null);
    setEntryId(null);
    setScreen('entry');
    setGridFocus((g) => g + 1);
  }, []);

  useEffect(() => {
    if (
      !draftEditRequestedId ||
      detail?.id !== draftEditRequestedId ||
      draftEditStartedId.current === draftEditRequestedId
    ) {
      return;
    }
    draftEditStartedId.current = draftEditRequestedId;
    setDraftEditRequestedId(null);
    startAmend(detail);
  }, [detail, draftEditRequestedId, startAmend]);

  const sentLines = () =>
    filledLines(lines).map((l) => ({
      accountId: l.accountId,
      debit: l.debit ?? undefined,
      credit: l.credit ?? undefined,
      description: l.description || undefined,
      ...partyFields(l, partyColumn),
      ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
    }));

  const createDraft = useMutation({
    mutationFn: () =>
      journalControllerCreateDraft({
        entryDate: newDate.format('YYYY-MM-DD'),
        description: newDescription || undefined,
        voucherType: newVoucherType,
        voucherKindId: newVoucherKindId,
        lines: sentLines(),
      }),
    onSuccess: (res) => {
      apiMessage.success(t('common.saved'));
      clearEntryDraft();
      invalidate();
      setEntryId(res.data.id);
    },
    // The API counts only the rows sent (those with an account); name the row on screen.
    onError: (err) =>
      void apiMessage.error(
        errorText(err, (line) => {
          const sent = filledLines(lines)[line - 1];
          return sent ? lines.indexOf(sent) + 1 : undefined;
        }),
      ),
  });

  const updateDraft = useMutation({
    mutationFn: (id: string) =>
      journalControllerUpdateDraft(
        id,
        {
          entryDate: newDate.format('YYYY-MM-DD'),
          description: newDescription || undefined,
          voucherType: newVoucherType,
          ...(newVoucherKindId !== (amendTarget?.voucherKind?.id ?? null)
            ? { voucherKindId: newVoucherKindId }
            : {}),
          lines: sentLines(),
        },
        { headers: editLock.headers },
      ),
    onSuccess: (res) => {
      apiMessage.success(t('common.saved'));
      invalidate();
      setAmendTarget(null);
      setEntryId(res.data.id);
    },
    onError: (err) =>
      apiMessage.error(
        errorText(err, (line) => {
          const sent = filledLines(lines)[line - 1];
          return sent ? lines.indexOf(sent) + 1 : undefined;
        }),
      ),
  });

  const unpost = useMutation({
    mutationFn: (request: { id: string; reason: string }) =>
      journalControllerUnpost(request.id, { reason: request.reason }, { headers: idemHeaders() }),
    onSuccess: (res) => {
      apiMessage.success(t('journal.unposted'));
      setUnpostTarget(null);
      setUnpostReason('');
      invalidate();
      startAmend(res.data);
    },
    onError: (err) => void apiMessage.error(errorText(err)),
  });

  const unpostDialog = (
    <Modal
      open={unpostTarget !== null}
      title={t('journal.unpostTitle')}
      okText={t('journal.unpost')}
      cancelText={t('common.cancel')}
      confirmLoading={unpost.isPending}
      okButtonProps={{ disabled: unpostReason.trim().length < 3 }}
      onCancel={() => {
        setUnpostTarget(null);
        setUnpostReason('');
      }}
      onOk={() => {
        if (unpostTarget && unpostReason.trim().length >= 3) {
          unpost.mutate({ id: unpostTarget, reason: unpostReason.trim() });
        }
      }}
    >
      <Input.TextArea
        autoSize={{ minRows: 3, maxRows: 6 }}
        maxLength={500}
        value={unpostReason}
        onChange={(event) => setUnpostReason(event.target.value)}
        placeholder={t('journal.unpostReason')}
      />
    </Modal>
  );

  const saveNew = () => {
    // The check below is incomplete until the account mappings load (Ctrl+S too).
    if (!partyRules.ready) return;
    const filled = filledLines(lines);
    if (filled.length < 2) {
      apiMessage.error(t('journal.minLines'));
      return;
    }
    // A saved draft cannot be edited: catch the rows the API would refuse to post now.
    const problem = firstLineProblem(lines, partyColumn.kindByAccount, partyColumn.sideOf, centreRules);
    setMissingParty(problem?.rule === 'PARTY_REQUIRED' ? lines[problem.index].key : null);
    setMissingCentre(problem && problem.rule.startsWith('COST_CENTER') ? lines[problem.index].key : null);
    if (problem) {
      apiMessage.error(lineProblemText(t, problem));
      return;
    }
    if (amendTarget) {
      updateDraft.mutate(amendTarget.id);
    } else {
      createDraft.mutate();
    }
  };

  const postEntry = useMutation({
    mutationFn: (id: string) =>
      journalControllerPost(id, { headers: { ...idemHeaders(), ...editLock.headers } }),
    onSuccess: () => {
      apiMessage.success(t('journal.posted'));
      invalidate();
    },
    // A refused line of a saved draft can only be fixed by entering the entry again.
    onError: (err) =>
      void apiMessage.error(
        err instanceof ApiError && typeof err.details?.line === 'number'
          ? `${errorText(err)} ${t('journal.fixDraftHint')}`
          : errorText(err),
      ),
  });

  const reverseEntry = useMutation({
    mutationFn: (v: { id: string; date: Dayjs }) =>
      journalControllerReverse(
        v.id,
        { reversalDate: v.date.format('YYYY-MM-DD') },
        { headers: { ...idemHeaders(), ...editLock.headers } },
      ),
    onSuccess: () => {
      apiMessage.success(t('journal.reversed'));
      setReverseTarget(null);
      invalidate();
    },
    onError,
  });

  const deleteDraft = useMutation({
    mutationFn: (id: string) => journalControllerDeleteDraft(id, { headers: editLock.headers }),
    onSuccess: () => {
      apiMessage.success(t('common.deleted'));
      invalidate();
      backToList();
    },
    onError,
  });

  // Shortcuts on an open entry: Ctrl+S saves a new draft, Ctrl+Enter posts a
  // saved draft (behind the same confirmation as the button).
  const { modal } = App.useApp();
  const openDraft = screen === 'entry' && detail?.status === 'DRAFT' ? detail : null;
  useDocShortcuts({
    onSave: screen === 'entry' && !entryId ? () => !createDraft.isPending && !updateDraft.isPending && saveNew() : undefined,
    onPost: openDraft
      ? () => {
          if (postEntry.isPending || lockedByOther) return;
          modal.confirm({
            title: t('journal.confirmPost'),
            onOk: () => postEntry.mutate(openDraft.id),
          });
        }
      : undefined,
  });

  // ============================ LIST VIEW ============================
  if (screen === 'list') {
    return (
      <div>
        <PageHeader title={t('journal.title')} />
        <Card>
        {contextHolder}
        {unpostDialog}
        <ListToolbar
          search={list.search}
          onSearch={list.setSearch}
          filters={
            <>
                <Select
                  allowClear
                  placeholder={t('journal.allStatuses')}
                  value={statusFilter}
                  onChange={(v) => setStatusFilter(v)}
                  options={[
                    { value: 'DRAFT', label: t('journal.draft') },
                    { value: 'POSTED', label: t('journal.postedStatus') },
                  ]}
                />
                <Select
                  allowClear
                  placeholder={t('journal.voucherType')}
                  value={typeFilter}
                  onChange={(v) => setTypeFilter(v)}
                  options={[
                    ...VOUCHER_TYPES.map((vt) => ({
                      value: vt,
                      label: t(VOUCHER_TYPE_LABEL[vt]),
                    })),
                    ...customVoucherKinds.map((kind) => ({
                      value: `KIND:${kind.id!}`,
                      label: kind.isActive
                        ? displayName(kind)
                        : `${displayName(kind)} (${t('journal.voucherKinds.inactive')})`,
                    })),
                  ]}
                />
            </>
          }
          count={list.total}
          actions={
              <Dropdown.Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => openNew()}
                menu={{
                  items: [
                    ...VOUCHER_TYPES.map((vt) => ({
                      key: vt,
                      label: t(VOUCHER_TYPE_LABEL[vt]),
                    })),
                    ...activeVoucherKinds.map((kind) => ({
                      key: `KIND:${kind.id!}`,
                      label: displayName(kind),
                    })),
                  ],
                  onClick: ({ key }) => {
                    const value = String(key);
                    openNew(
                      value.startsWith('KIND:') ? 'JOURNAL' : value as VoucherType,
                      value.startsWith('KIND:') ? value.slice(5) : null,
                    );
                  },
                }}
              >
                {t('journal.newEntry')}
              </Dropdown.Button>
          }
        />
        <ResponsiveTable<JournalEntryListItemDto>
          rowKey="id"
          loading={list.query.isLoading}
          dataSource={list.rows}
          locale={tableLocale(
            list.query,
            list.search.trim() || statusFilter || typeFilter
              ? t('common.noResults')
              : (
                  <EmptyCta
                    description={t('common.emptyCta.journal')}
                    actionLabel={t('journal.newEntry')}
                    onClick={() => openNew()}
                  />
                ),
          )}
          pagination={list.pagination}
          onChange={list.onTableChange}
          onRow={(e) => ({ onClick: () => openEntry(e.id), style: { cursor: 'pointer' } })}
          mobileCard={{
            title: (entry) => entry.entryNo ?? '—',
            subtitle: (entry) => (
              <>
                {formatDate(entry.entryDate)}
                {entryDescription(t, entry) ? ` · ${entryDescription(t, entry)}` : ''}
              </>
            ),
            amount: (entry) => amountCell(entry.totalDebit),
            status: (entry) =>
              entry.status !== 'POSTED' ? (
                <Tag>{t('journal.draft')}</Tag>
              ) : entry.reversals?.length ? (
                <Tag color="orange">{t('journal.reversedStatus')}</Tag>
              ) : (
                <Tag color="green">{t('journal.postedStatus')}</Tag>
              ),
            meta: (entry) => [<EntryVoucherTag entry={entry} />],
            actions: (entry) =>
              entry.status === 'DRAFT' ? (
                <Space>
                  {can(PERMISSIONS.JOURNAL_MANAGE) && can(PERMISSIONS.JOURNAL_POST) && (
                    <EditRowButton onClick={() => requestDraftEdit(entry.id)} />
                  )}
                  <Popconfirm title={t('journal.confirmPost')} onConfirm={() => postEntry.mutate(entry.id)}>
                    <Button size="small" type="primary">
                      {t('journal.post')}
                    </Button>
                  </Popconfirm>
                  <Popconfirm title={t('common.confirmDelete')} onConfirm={() => deleteDraft.mutate(entry.id)}>
                    <Button size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                </Space>
              ) : null,
          }}
          columns={[
            {
              title: t('journal.entryNo'),
              dataIndex: 'entryNo',
              key: 'entryNo',
              sorter: true,
              sortOrder: list.sortOrderOf('entryNo'),
              className: 'nowrap',
              width: 160,
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('journal.voucherType'),
              dataIndex: 'voucherType',
              width: 110,
              render: (_v: VoucherType | undefined, entry: JournalEntryListItemDto) => <EntryVoucherTag entry={entry} />,
            },
            {
              title: t('journal.date'),
              dataIndex: 'entryDate',
              key: 'entryDate',
                sorter: true,
                sortOrder: list.sortOrderOf('entryDate'),
                width: 110,
                render: (v: string) => formatDate(v),
              },
              {
                title: t('common.description'),
                dataIndex: 'description',
                render: (_v: string | null, e: JournalEntryListItemDto) =>
                  entryDescription(t, e) || '—',
            },
            {
              title: t('common.status'),
              dataIndex: 'status',
              width: 100,
              // BUILD_PLAN §16: fixed colours for draft / posted / reversed.
              render: (v: string, e: JournalEntryListItemDto) =>
                v !== 'POSTED' ? (
                  <Tag>{t('journal.draft')}</Tag>
                ) : e.reversals?.length ? (
                  <Tag color="orange">{t('journal.reversedStatus')}</Tag>
                ) : (
                  <Tag color="green">{t('journal.postedStatus')}</Tag>
                ),
            },
            {
              title: t('journal.debit'),
              dataIndex: 'totalDebit',
              width: 110,
              align: 'right', className: 'num',
              render: amountCell,
            },
            {
              title: t('common.actions'), key: 'actions',
              width: 160,
              render: (_: unknown, e: JournalEntryListItemDto) => (
                <Space onClick={(ev) => ev.stopPropagation()}>
                  {e.status === 'DRAFT' && (
                    <>
                      {can(PERMISSIONS.JOURNAL_MANAGE) && can(PERMISSIONS.JOURNAL_POST) && (
                        <EditRowButton onClick={() => requestDraftEdit(e.id)} />
                      )}
                      <Popconfirm
                        title={t('journal.confirmPost')}
                        onConfirm={() => postEntry.mutate(e.id)}
                      >
                        <Button size="small" type="primary">
                          {t('journal.post')}
                        </Button>
                      </Popconfirm>
                      <Popconfirm
                        title={t('common.confirmDelete')}
                        onConfirm={() => deleteDraft.mutate(e.id)}
                      >
                        <Button size="small" danger>
                          {t('common.delete')}
                        </Button>
                      </Popconfirm>
                    </>
                  )}
                  {e.status === 'POSTED' &&
                    e.sourceType === 'MANUAL_JOURNAL' &&
                    !e.reversals?.length &&
                    !e.reversalOfId &&
                    can(PERMISSIONS.JOURNAL_UNPOST) && (
                      <Button size="small" onClick={() => setUnpostTarget(e.id)}>
                        {t('journal.unpost')}
                      </Button>
                    )}
                </Space>
              ),
            },
          ]}
        />
        </Card>
      </div>
    );
  }

  if (amendTarget && editLock.state.status === 'acquiring') {
    return (
      <div>
        {contextHolder}
        <Alert type="info" showIcon message={t('common.documentLockAcquiring')} />
      </div>
    );
  }

  // ============================ ENTRY VIEW ============================
  const isNew = !entryId;
  const entry = detail ?? null;

  return (
    <div>
      {contextHolder}
      {entryId && !amendTarget && (
        <DocumentLockBanner docType="JOURNAL_ENTRY" id={entryId} query={lockStatus} />
      )}
        {unpostDialog}
        <DocLayout
          title={
          amendTarget
            ? t('common.edit')
            : isNew
              ? t('journal.newEntry')
              : t(VOUCHER_TYPE_LABEL[entry?.voucherType ?? 'JOURNAL'])
        }
        docNo={amendTarget ? amendTarget.entryNo : entry?.entryNo}
        status={amendTarget ? amendTarget.status : isNew ? 'DRAFT' : entry?.status}
        onBack={() => confirmLeave(backToList)}
        actions={
          isNew ? (
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={createDraft.isPending || updateDraft.isPending}
              disabled={
                !partyRules.ready ||
                (amendTarget !== null && !draftFreshReady) ||
                (amendTarget !== null &&
                  editLock.state.status !== 'held' &&
                  editLock.state.status !== 'reconnecting')
              }
              onClick={saveNew}
            >
              {t('journal.saveDraft')}
              <span className="doc-kbd">Ctrl+S</span>
            </Button>
          ) : (
            entry && (
              <>
                {entry.status === 'DRAFT' && (
                  <>
                    {can(PERMISSIONS.JOURNAL_MANAGE) && can(PERMISSIONS.JOURNAL_POST) && (
                      <Tooltip title={lockActionTooltip}>
                        <span>
                          <Button
                            icon={<EditOutlined />}
                            disabled={lockedByOther}
                            onClick={() => startAmend(entry)}
                          >
                            {t('common.edit')}
                          </Button>
                        </span>
                      </Tooltip>
                    )}
                    <Tooltip title={lockActionTooltip}>
                      <span>
                        <Popconfirm
                          disabled={lockedByOther}
                          title={t('journal.confirmPost')}
                          onConfirm={() => postEntry.mutate(entry.id)}
                        >
                          <Button type="primary" loading={postEntry.isPending} disabled={lockedByOther}>
                            {t('journal.post')}
                            <span className="doc-kbd">Ctrl+Enter</span>
                          </Button>
                        </Popconfirm>
                      </span>
                    </Tooltip>
                    <Tooltip title={lockActionTooltip}>
                      <span>
                        <Popconfirm
                          disabled={lockedByOther}
                          title={t('common.confirmDelete')}
                          onConfirm={() => deleteDraft.mutate(entry.id)}
                        >
                          <Button danger icon={<DeleteOutlined />} disabled={lockedByOther}>
                            {t('common.delete')}
                          </Button>
                        </Popconfirm>
                      </span>
                    </Tooltip>
                  </>
                )}
                {entry.status === 'POSTED' &&
                  !entry.reversals?.length &&
                  !entry.reversalOf &&
                  !entry.isClosing &&
                  !entry.isOpening &&
                  entry.sourceType === 'MANUAL_JOURNAL' &&
                  can(PERMISSIONS.JOURNAL_UNPOST) && (
                  <Tooltip title={lockActionTooltip}>
                    <span>
                      <Button disabled={lockedByOther} onClick={() => setUnpostTarget(entry.id)}>
                        {t('journal.unpost')}
                      </Button>
                    </span>
                  </Tooltip>
                )}
                {entry.status === 'POSTED' && !entry.reversals?.length && REVERSIBLE_HERE.has(entry.sourceType ?? 'MANUAL_JOURNAL') && (
                  <Tooltip title={lockActionTooltip}>
                    <span>
                      <Button icon={<SwapOutlined />} disabled={lockedByOther} onClick={() => setReverseTarget(entry)}>
                        {t('journal.reverse')}
                      </Button>
                    </span>
                  </Tooltip>
                )}
                <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
                  {t('common.print')}
                </Button>
              </>
            )
          )
        }
      >
        {amendTarget && editLock.state.status === 'reconnecting' && (
          <Alert className="doc-section" type="warning" showIcon message={t('common.documentLockReconnecting')} />
        )}
        {amendTarget && editLock.state.status === 'lost' && (
          <Alert className="doc-section" type="error" showIcon message={t('common.documentLockLost')} />
        )}
        {amendTarget && editLock.state.status === 'error' && (
          <Alert className="doc-section" type="error" showIcon message={t('errors.INTERNAL')} />
        )}
        {isNew ? (
          <DocFields>
            <DocField
              field="voucherType"
              label={t('journal.voucherType')}
              onKeyDown={enterTo(() => focusNamedField('date'))}
            >
              <GridSelect
                value={newVoucherKindId ? `KIND:${newVoucherKindId}` : newVoucherType}
                onChange={(value) => {
                  if (String(value).startsWith('KIND:')) {
                    setNewVoucherKindId(String(value).slice(5));
                    setNewVoucherType('JOURNAL');
                  } else {
                    setNewVoucherKindId(null);
                    setNewVoucherType(value as VoucherType);
                  }
                }}
                options={[
                  ...VOUCHER_TYPES.map((vt) => ({
                    value: vt,
                    label: t(VOUCHER_TYPE_LABEL[vt]),
                  })),
                  ...voucherKinds
                    .filter((kind) => !kind.isSystem && kind.id && (kind.isActive || kind.id === newVoucherKindId))
                    .map((kind) => ({
                      value: `KIND:${kind.id!}`,
                      label: displayName(kind),
                      disabled: !kind.isActive,
                    })),
                ]}
              />
            </DocField>
            <DocField
              field="date"
              label={t('journal.date')}
              onKeyDown={enterTo(() => focusNamedField('description'))}
            >
              <DatePicker value={newDate} onChange={(d) => d && setNewDate(d)} />
            </DocField>
            <DocField
              field="description"
              wide
              label={t('common.description')}
              onKeyDown={enterTo(focusFirstGridCell)}
            >
              <Input
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                maxLength={500}
                placeholder={t('common.description')}
              />
            </DocField>
          </DocFields>
        ) : (
          <DocFields>
            <DocField label={t('journal.voucherType')}>
              <DocValue>{entry ? <EntryVoucherTag entry={entry} /> : '—'}</DocValue>
            </DocField>
            <DocField label={t('journal.date')}>
              <DocValue>{entry ? formatDate(entry.entryDate) : '—'}</DocValue>
            </DocField>
            <DocField label={t('common.description')} wide>
              <DocValue>{entry ? entryDescription(t, entry) || '—' : '—'}</DocValue>
            </DocField>
            {entry?.reversalOf && (
              <DocField label={t('journal.reversalOf')}>
                <DocValue>
                  <span className="doc-no">{entry.reversalOf.entryNo ?? '—'}</span>
                </DocValue>
              </DocField>
            )}
          </DocFields>
        )}

        {isNew && !partyRules.ready && (
          // Saving waits for the account mappings: without them a legacy
          // control account would pass the check and fail at posting.
          <Alert
            className="doc-section"
            role={partyRules.failed ? 'alert' : 'status'}
            type={partyRules.failed ? 'error' : 'info'}
            showIcon
            message={partyRules.failed ? t('journal.rulesFailed') : t('journal.rulesLoading')}
            description={partyRules.failed ? queryErrorMessage(partyRules.error, t) : undefined}
            action={
              partyRules.failed && (
                <Button size="small" loading={partyRules.retrying} onClick={partyRules.retry}>
                  {t('common.retry')}
                </Button>
              )
            }
          />
        )}
        {isNew ? (
          <JournalLinesGrid
            lines={lines}
            onChange={setLines}
            accountOptions={accountOptions}
            accountOnOpen={() => refetchIfOlderThan(accountsQuery, PICKER_FRESH_MS)}
            focusSignal={gridFocus}
            partyColumn={partyColumnWithDraftLabels}
            costCenterColumn={costCenterColumn}
            missingParty={missingParty}
            missingCostCenter={missingCentre}
            onCreateAccount={
              can(PERMISSIONS.ACCOUNT_MANAGE)
                ? (lineKey, row, typedText) => setQuickCreate({ kind: 'account', lineKey, row, typedText })
                : undefined
            }
            onCreateParty={
              can(PERMISSIONS.PARTIES_MANAGE)
                ? (lineKey, row, need, typedText) =>
                    setQuickCreate({ kind: 'party', lineKey, row, need, typedText })
                : undefined
            }
          />
        ) : detailLoading ? (
          <div className="doc-section">{t('common.loading')}</div>
        ) : (
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={entry?.lines ?? []}
            columns={[
              {
                title: '#',
                width: 50,
                render: (_: unknown, __: JournalEntryLineDto, i: number) => i + 1,
              },
              {
                title: t('journal.account'),
                render: (_: unknown, l: JournalEntryLineDto) => codeAndName(l.account),
              },
              {
                title: t('journal.party'),
                render: (_: unknown, l: JournalEntryLineDto) => partyName(l.partyId) ?? '—',
              },
              ...(centres.enabled
                ? [
                    {
                      title: t('costCenters.column'),
                      render: (_: unknown, l: JournalEntryLineDto) => centres.nameOf(l.costCenterId) || '—',
                    },
                  ]
                : []),
              {
                title: t('common.description'),
                dataIndex: 'description',
                render: (_v: string | null, l: JournalEntryLineDto) =>
                  entryDescription(t, l) || '—',
              },
              {
                title: t('journal.debit'),
                dataIndex: 'debit',
                width: 130,
                align: 'right', className: 'num',
                render: amountOrBlankCell,
              },
              {
                title: t('journal.credit'),
                dataIndex: 'credit',
                width: 130,
                align: 'right', className: 'num',
                render: amountOrBlankCell,
              },
            ]}
            summary={() => (
              <Table.Summary.Row style={{ fontWeight: 600 }}>
                <Table.Summary.Cell index={0} colSpan={centres.enabled ? 5 : 4}>
                  {t('journal.total')}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={1} align="right">
                  {entry ? <Num>{formatMoney(entry.totalDebit, t)}</Num> : ''}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={2} align="right">
                  {entry ? <Num>{formatMoney(entry.totalCredit, t)}</Num> : ''}
                </Table.Summary.Cell>
              </Table.Summary.Row>
            )}
           scroll={{ x: 'max-content' }}/>
        )}
      </DocLayout>

      {/* Reverse modal */}
      <Modal
        title={t('journal.reverseTitle')}
        open={!!reverseTarget}
        onCancel={() => setReverseTarget(null)}
        onOk={() =>
          reverseTarget &&
          reverseDate &&
          reverseEntry.mutate({ id: reverseTarget.id, date: reverseDate })
        }
        confirmLoading={reverseEntry.isPending}
      >
        <div style={{ marginBottom: 12 }}>
          <Typography.Text type="secondary">
            {reverseTarget?.entryNo} — {reverseTarget ? entryDescription(t, reverseTarget) : ''}
          </Typography.Text>
        </div>
        <div>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>
            {t('journal.reversalDate')}
          </Typography.Text>
          <DatePicker
            value={reverseDate}
            onChange={setReverseDate}
            style={{ width: '100%' }}
          />
        </div>
      </Modal>
      <AccountFormDialog
        open={quickCreate?.kind === 'account'}
        initialValues={quickCreate?.kind === 'account' ? { nameAr: quickCreate.typedText } : undefined}
        onCancel={() => {
          const row = quickCreate?.kind === 'account' ? quickCreate.row : undefined;
          setQuickCreate(null);
          if (row !== undefined) requestAnimationFrame(() => focusCellEl(document.querySelector<HTMLElement>(`[data-cell="${row}-1"]`)));
        }}
        onSaved={(created) => {
          queryClient.setQueryData<AccountRow[]>(ACCOUNTS_QUERY_KEY, (rows = []) => [
            ...rows.filter((row) => row.id !== created.id),
            created,
          ]);
          void queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
          const pending = quickCreate;
          setQuickCreate(null);
          if (pending?.kind === 'account') {
            const isIncomeStatement = costCenterRulesByAccount([created]).income.has(created.id);
            if (created.isPostable) {
              setLines((current) =>
                current.map((line) =>
                  line.key === pending.lineKey
                    ? {
                        ...line,
                        accountId: created.id,
                        ...(isIncomeStatement ? {} : { costCenterId: undefined }),
                      }
                    : line,
                ),
              );
            } else {
              setLines((current) =>
                current.map((line) =>
                  line.key === pending.lineKey
                    ? {
                        ...line,
                        accountId: undefined,
                        partyId: undefined,
                        partyType: undefined,
                        costCenterId: undefined,
                      }
                    : line,
                ),
              );
              apiMessage.warning(t('errors.ACCOUNT_NOT_POSTABLE'));
            }
            requestAnimationFrame(() => focusCellEl(document.querySelector<HTMLElement>(`[data-cell="${pending.row}-1"]`)));
          }
        }}
        editing={null}
      />
      <PartyFormDialog
        open={quickCreate?.kind === 'party'}
        initialValues={
          quickCreate?.kind === 'party'
            ? {
                nameAr: quickCreate.typedText,
                partyType: quickCreate.need === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER',
              }
            : undefined
        }
        lockPartyType
        onCancel={() => {
          const row = quickCreate?.kind === 'party' ? quickCreate.row : undefined;
          setQuickCreate(null);
          if (row !== undefined) requestAnimationFrame(() => focusCellEl(document.querySelector<HTMLElement>(`[data-cell="${row}-5"]`)));
        }}
        onSaved={(created) => {
          rememberParty(created);
          void queryClient.invalidateQueries({ queryKey: ['parties'] });
          const pending = quickCreate;
          setQuickCreate(null);
          if (pending?.kind === 'party') {
            setLines((current) =>
              current.map((line) => (line.key === pending.lineKey ? { ...line, partyId: created.id } : line)),
            );
            requestAnimationFrame(() => focusCellEl(document.querySelector<HTMLElement>(`[data-cell="${pending.row}-5"]`)));
          }
        }}
      />
    </div>
  );
}
