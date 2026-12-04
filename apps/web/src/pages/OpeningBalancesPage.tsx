import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { InboxOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, App, Button, Card, Input, Space, Table, Tag, Typography, message } from 'antd';
import { DatePicker } from '../components/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  ApiError,
  accountingControllerListMappings,
  fiscalControllerListYears,
  journalControllerGet,
  journalControllerList,
  journalControllerOpening,
  journalControllerReverse,
  type AccountMappingSlotDto,
  type FiscalYearListItemDto,
  type JournalControllerListSort,
  type JournalControllerListSourceType,
  type JournalEntryLineDto,
  type JournalEntryListItemDto,
} from '@erp/api-client';
import { DocField, DocFields, DocLayout, DocValue, useDocShortcuts } from '../components/DocLayout';
import { enterTo, focusFirstGridCell, focusNamedField } from '../components/GridSelect';
import {
  emptyLine,
  JournalLinesGrid,
  partyFields,
  type JournalLineDraft,
} from '../components/JournalLinesGrid';
import { Num } from '../components/Num';
import { PageHeader } from '../components/PageHeader';
import { tableLocale } from '../components/QueryState';
import { ReverseButton } from '../components/ReverseButton';
import { usePartyColumn } from '../components/usePartyColumn';
import {
  costCenterRulesByAccount,
  firstLineProblem,
  lineProblemText,
} from '../components/journalLineChecks';
import { costCenterOptions, useCostCenters } from '../hooks/useCostCenters';
import { amountCell, amountOrBlankCell } from '../format/cells';
import { formatAmount, formatMoney } from '../format/number';
import { formatDate } from '../format/date';
import { entryDescription } from '../i18n/entryDescription';
import { codeAndName } from '../i18n/displayName';
import { idemHeaders } from '../idempotency';
import { useNewFromUrl } from '../useNewFromUrl';
import { openingPlug } from './opening/openingPlug';
import { selectPostable, useAccounts } from '../hooks/useAccounts';
import { usePagedQuery } from '../hooks/usePagedQuery';

/** A line of the opening form that has its account chosen (the lines the API receives). */
type FilledLine = JournalLineDraft & { accountId: string };

const day = (v: string) => v.slice(0, 10);

/** Start of the open fiscal year holding today, else of the earliest open year. */
function defaultOpeningDate(years: FiscalYearListItemDto[] | undefined): Dayjs {
  const open = (years ?? [])
    .filter((y) => y.status === 'OPEN')
    .sort((a, b) => day(a.startDate).localeCompare(day(b.startDate)));
  const today = dayjs().format('YYYY-MM-DD');
  const current = open.find((y) => day(y.startDate) <= today && today <= day(y.endDate));
  const year = current ?? open[0];
  return year ? dayjs(day(year.startDate)) : dayjs().startOf('year');
}

/**
 * Opening balances (§8.6): one posted OPENING entry per submission for
 * accounts, customers and suppliers. The difference goes to the
 * OPENING_BALANCE_EQUITY account (server-side); opening stock is entered as
 * an OPENING stock adjustment, never on the inventory account.
 */
export function OpeningBalancesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { modal } = App.useApp();
  const [apiMessage, contextHolder] = message.useMessage();

  const [screen, setScreen] = useState<'list' | 'entry' | 'view'>('list');
  const [viewId, setViewId] = useState<string | null>(null);
  const [entryDate, setEntryDate] = useState<Dayjs>(dayjs());
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<JournalLineDraft[]>([emptyLine(1), emptyLine(2)]);
  // Rows marked after the check before posting (the same marks as the journal).
  const [missingParty, setMissingParty] = useState<number | null>(null);
  const [missingCentre, setMissingCentre] = useState<number | null>(null);
  const [formSeq, setFormSeq] = useState(0);
  // One key per opened form: a double click or a retry after a lost response
  // replays the same entry instead of posting a second one.
  const idemKey = useMemo(() => crypto.randomUUID(), [formSeq]);

  // Server-paged (ADR-022): the opening entries only, newest first, one page at a time.
  const list = usePagedQuery<
    JournalEntryListItemDto,
    { sourceType?: JournalControllerListSourceType },
    JournalControllerListSort
  >({
    key: ['journal-entries', 'opening'],
    filters: { sourceType: 'OPENING_ENTRY' },
    defaultSort: '-entryDate',
    fetch: (params, signal) => journalControllerList(params, { signal }).then((r) => r.data),
    enabled: screen === 'list',
  });
  const accounts = useAccounts();
  const mappings = useQuery({
    queryKey: ['account-mappings'],
    queryFn: ({ signal }) => accountingControllerListMappings({ signal }).then((r) => r.data),
  });
  const years = useQuery({
    queryKey: ['fiscal-years'],
    queryFn: ({ signal }) => fiscalControllerListYears({ signal }).then((r) => r.data),
  });
  const detail = useQuery({
    queryKey: ['journal-entry', viewId],
    queryFn: ({ signal }) => journalControllerGet(viewId!, { signal }).then((r) => r.data),
    enabled: screen === 'view' && !!viewId,
  });
  // The picker and labels follow the lines on screen: the draft's, or the saved entry's.
  const { partyColumn, partyName } = usePartyColumn(accounts.data, {
    shownPartyIds: screen === 'view' ? (detail.data?.lines ?? []).map((l) => l.partyId) : lines.map((l) => l.partyId),
    enabled: screen === 'entry',
  });

  const mapped = (key: AccountMappingSlotDto['mappingKey']) => mappings.data?.find((m) => m.mappingKey === key);
  const equityAccount = mapped('OPENING_BALANCE_EQUITY')?.account ?? null;
  const inventoryAccountId = mapped('INVENTORY')?.accountId ?? null;

  // The plug account is added by the server, and the inventory account is
  // fed by the opening stock adjustment — neither is typed here.
  const accountOptions = selectPostable(accounts.data ?? [])
    .filter((a) => a.id !== inventoryAccountId && a.id !== equityAccount?.id)
    .map((a) => ({ value: a.id, label: codeAndName(a) }));

  // Cost centres (ADR-024 §1) only while the company has them on: the column and the check.
  const centres = useCostCenters();
  const costCenterColumn = centres.enabled
    ? {
        options: costCenterOptions(centres.rows, lines.map((l) => l.costCenterId)),
        ...costCenterRulesByAccount(accounts.data),
      }
    : undefined;
  const centreRules = centres.enabled
    ? { enabled: true, ...costCenterRulesByAccount(accounts.data) }
    : undefined;

  const filled = lines.filter((l): l is FilledLine => !!l.accountId);
  const plug = openingPlug(filled);
  const equityLabel = equityAccount ? codeAndName(equityAccount) : t('opening.equityAccount');
  const plugText =
    plug.side === null
      ? t('opening.noDifference')
      : t(plug.side === 'CREDIT' ? 'opening.plugCredit' : 'opening.plugDebit', {
          amount: formatAmount(plug.amount),
          account: equityLabel,
        });

  const onError = (err: unknown) =>
    void apiMessage.error(
      err instanceof ApiError
        ? t(`errors.${err.code}`, { defaultValue: err.message })
        : t('errors.INTERNAL'),
    );

  const openNew = () => {
    setEntryDate(defaultOpeningDate(years.data));
    setDescription(t('opening.defaultDescription'));
    setLines([emptyLine(1), emptyLine(2)]);
    setMissingParty(null);
    setMissingCentre(null);
    setFormSeq((s) => s + 1);
    setScreen('entry');
  };
  useNewFromUrl(openNew);

  const openEntry = (id: string) => {
    setViewId(id);
    setScreen('view');
  };
  const backToList = () => {
    setScreen('list');
    setViewId(null);
  };
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['journal-entries'] });
    void queryClient.invalidateQueries({ queryKey: ['journal-entry'] });
  };

  const postOpening = useMutation({
    mutationFn: () =>
      journalControllerOpening(
        {
          entryDate: entryDate.format('YYYY-MM-DD'),
          description: description || undefined,
          lines: filled.map((l) => ({
            accountId: l.accountId,
            debit: l.debit || undefined,
            credit: l.credit || undefined,
            description: l.description || undefined,
            ...partyFields(l, partyColumn),
            ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
          })),
        },
        { headers: { 'Idempotency-Key': idemKey } },
      ),
    onSuccess: (res) => {
      const created = res.data;
      apiMessage.success(t('opening.posted', { entryNo: created.entryNo ?? '' }));
      invalidate();
      openEntry(created.id);
    },
    onError,
  });

  const reverse = useMutation({
    mutationFn: (v: { id: string; date: string }) =>
      journalControllerReverse(v.id, { reversalDate: v.date }, { headers: idemHeaders() }),
    onSuccess: () => {
      apiMessage.success(t('journal.reversed'));
      invalidate();
    },
    onError,
  });

  const submit = () => {
    if (postOpening.isPending) return;
    if (filled.length === 0) {
      apiMessage.error(t('opening.noLines'));
      return;
    }
    // The same check as the journal before saving: a posted entry cannot be fixed afterwards.
    const problem = firstLineProblem(lines, partyColumn.kindByAccount, partyColumn.sideOf, centreRules);
    setMissingParty(problem?.rule === 'PARTY_REQUIRED' ? lines[problem.index].key : null);
    setMissingCentre(problem && problem.rule.startsWith('COST_CENTER') ? lines[problem.index].key : null);
    if (problem) {
      apiMessage.error(lineProblemText(t, problem));
      return;
    }
    modal.confirm({
      title: t('opening.confirmTitle'),
      content: (
        <Space direction="vertical" size={2}>
          <span>
            {t('journal.date')}: <strong><Num>{formatDate(entryDate.format('YYYY-MM-DD'))}</Num></strong>
          </span>
          <span>
            {t('journal.debit')}: <Num>{formatAmount(plug.totalDebit)}</Num> — {t('journal.credit')}:{' '}
            <Num>{formatAmount(plug.totalCredit)}</Num>
          </span>
          <span>{plugText}</span>
          <Typography.Text type="secondary">{t('opening.confirmNote')}</Typography.Text>
        </Space>
      ),
      okText: t('journal.post'),
      onOk: () => postOpening.mutate(),
    });
  };

  useDocShortcuts({ onPost: screen === 'entry' ? submit : undefined });

  const stockHint = (
    <Alert
      type="info"
      showIcon
      icon={<InboxOutlined />}
      message={t('opening.stockHintTitle')}
      description={t('opening.stockHint')}
      action={
        <Button size="small" onClick={() => navigate('/stock?tab=adjustments')}>
          {t('opening.openStockAdjustments')}
        </Button>
      }
      style={{ marginBottom: 16 }}
    />
  );

  // ============================ LIST ============================
  if (screen === 'list') {
    return (
      <div>
        {contextHolder}
        <PageHeader
          title={t('opening.title')}
          subtitle={t('opening.subtitle', { account: equityLabel })}
          actions={
            <Button type="primary" icon={<PlusOutlined />} onClick={openNew}>
              {t('opening.newEntry')}
            </Button>
          }
        />
        {stockHint}
        <Card>
          <Table
            rowKey="id"
            loading={list.query.isLoading}
            dataSource={list.rows}
            pagination={list.pagination}
            onChange={list.onTableChange}
            locale={tableLocale(list.query, t('opening.empty'))}
            onRow={(e) => ({ onClick: () => openEntry(e.id), style: { cursor: 'pointer' } })}
            columns={[
              {
                title: t('journal.entryNo'),
                dataIndex: 'entryNo',
                className: 'nowrap',
                width: 170,
                render: (v: string | null) => v ?? '—',
              },
              {
                title: t('journal.date'),
                dataIndex: 'entryDate',
                key: 'entryDate',
                sorter: true,
                sortOrder: list.sortOrderOf('entryDate'),
                width: 120,
                render: (v: string) => formatDate(v),
              },
              {
                title: t('common.description'),
                dataIndex: 'description',
                render: (_v: string | null, row: JournalEntryListItemDto) =>
                  entryDescription(t, row) || '—',
              },
              {
                title: t('common.status'),
                width: 110,
                render: (_: unknown, e: JournalEntryListItemDto) =>
                  e.postingKind === 'REVERSAL' ? (
                    <Tag color="orange">{t('opening.reversal')}</Tag>
                  ) : e.reversals?.length ? (
                    <Tag color="orange">{t('journal.reversedStatus')}</Tag>
                  ) : (
                    <Tag color="green">{t('journal.postedStatus')}</Tag>
                  ),
              },
              {
                title: t('journal.debit'),
                dataIndex: 'totalDebit',
                width: 140,
                align: 'right', className: 'num',
                render: amountCell,
              },
            ]}
           scroll={{ x: 'max-content' }}/>
        </Card>
      </div>
    );
  }

  // ============================ VIEW ============================
  if (screen === 'view') {
    const entry = detail.data;
    return (
      <div>
        {contextHolder}
        <DocLayout
          title={t('opening.entryTitle')}
          docNo={entry?.entryNo}
          status={entry?.status}
          onBack={backToList}
          actions={
            entry &&
            entry.status === 'POSTED' &&
            entry.postingKind !== 'REVERSAL' &&
            !entry.reversals?.length && (
              <ReverseButton
                size="middle"
                loading={reverse.isPending}
                onReverse={(date) => reverse.mutate({ id: entry.id, date })}
              />
            )
          }
        >
          <DocFields>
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
          <Table
            rowKey="id"
            size="small"
            loading={detail.isLoading}
            pagination={false}
            dataSource={entry?.lines ?? []}
            columns={[
              { title: '#', width: 50, render: (_: unknown, __: JournalEntryLineDto, i: number) => i + 1 },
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
              { title: t('journal.debit'), dataIndex: 'debit', width: 130, align: 'right', className: 'num', render: amountOrBlankCell },
              { title: t('journal.credit'), dataIndex: 'credit', width: 130, align: 'right', className: 'num', render: amountOrBlankCell },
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
        </DocLayout>
      </div>
    );
  }

  // ============================ NEW ENTRY ============================
  return (
    <div>
      {contextHolder}
      {stockHint}
      <DocLayout
        title={t('opening.newEntry')}
        onBack={backToList}
        actions={
          <Button type="primary" icon={<SendOutlined />} loading={postOpening.isPending} onClick={submit}>
            {t('journal.post')}
            <span className="doc-kbd">Ctrl+Enter</span>
          </Button>
        }
      >
        <DocFields>
          <DocField
            field="date"
            label={t('journal.date')}
            onKeyDown={enterTo(() => focusNamedField('description'))}
          >
            <DatePicker value={entryDate} allowClear={false} onChange={(d) => d && setEntryDate(d)} />
          </DocField>
          <DocField
            field="description"
            wide
            label={t('common.description')}
            onKeyDown={enterTo(focusFirstGridCell)}
          >
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              placeholder={t('common.description')}
            />
          </DocField>
        </DocFields>
        <JournalLinesGrid
          lines={lines}
          onChange={setLines}
          accountOptions={accountOptions}
          focusSignal={formSeq}
          partyColumn={partyColumn}
          costCenterColumn={costCenterColumn}
          missingParty={missingParty}
          missingCostCenter={missingCentre}
          footerNote={
            plug.totalDebit.isZero() && plug.totalCredit.isZero() ? null : (
              <Typography.Text type={plug.side === null ? 'success' : 'secondary'}>{plugText}</Typography.Text>
            )
          }
        />
      </DocLayout>
    </div>
  );
}
