import { useQuery } from '@tanstack/react-query';
import { PrinterOutlined } from '@ant-design/icons';
import { Button, Card, Select, Switch, Table, Tag, type TabsProps } from 'antd';
import { DatePicker } from '../components/DatePicker';
import dayjs, { type Dayjs } from 'dayjs';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  fiscalControllerListYears,
  journalControllerGeneralLedger,
  journalControllerPartyStatement,
  journalControllerTrialBalance,
  partiesControllerList,
  type TrialBalanceRowDto,
} from '@erp/api-client';
import { PageHeader } from '../components/PageHeader';
import { ModuleNotEnabled } from '../components/ModuleNotEnabled';
import { tableLocale } from '../components/QueryState';
import { ReportCriteria, WinField } from '../components/WinForm';
import { LoadMore } from '../components/LoadMore';
import { RemoteSelect, PICKER_PAGE_SIZE } from '../components/RemoteSelect';
import { bothNames, codeAndName } from '../i18n/displayName';
import { Num } from '../components/Num';
import { AgingTab } from './reports/AgingTab';
import { CashFlowTab } from './reports/CashFlowTab';
import { BalanceSheetTab } from './reports/BalanceSheetTab';
import { CostCenterStatementTab } from './reports/CostCenterStatementTab';
import { IncomeStatementTab } from './reports/IncomeStatementTab';
import { ItemBalancesTab } from './reports/ItemBalancesTab';
import { LedgerTable, sideCell, type LedgerLine, type LedgerSummary } from './reports/LedgerTable';
import { TaxSummaryTab } from './reports/TaxSummaryTab';
import { TradeSummaryTab } from './reports/TradeSummaryTab';
import { PriceListsReportTab } from './reports/PriceListsReportTab';
import { ExportButtons } from '../components/ExportButtons';
import { formatMoney } from '../format/number';
import { useAccounts } from '../hooks/useAccounts';
import { useCostCenters } from '../hooks/useCostCenters';
import { useUrlTab } from '../hooks/useUrlTab';
import { useAuth } from '../auth/AuthContext';
import { useKeysetQuery } from '../hooks/useKeysetQuery';
import { isReportTabAvailable } from './reports/reportAccess';

/** Opening / movement / closing, each debit and credit (ADR-008). */
const TB_COLUMNS = [
  'openingDebit',
  'openingCredit',
  'periodDebit',
  'periodCredit',
  'closingDebit',
  'closingCredit',
] as const;

/** Lines per "load more" page of a statement (ADR-022 §4). */
const STATEMENT_PAGE_LIMIT = 100;
const REPORT_TAB_KEYS = ['tb', 'is', 'bs', 'cf', 'gl', 'statement', 'cc', 'items', 'aging', 'tax', 'sales', 'price-lists', 'purchases'] as const;

/**
 * Company-wide reports (ADR-003 §13–§14): only for a member with access to every
 * branch. The API refuses them otherwise, so their tabs are hidden and their
 * queries never run for a branch-scoped member.
 */
export function ReportsPage() {
  const { t } = useTranslation();
  const { allBranches, hasModule } = useAuth();
  // ?tab=sales&from&to&groupBy (dashboard links) opens a report with those filters.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkFilters = {
    from: searchParams.get('from'),
    to: searchParams.get('to'),
    groupBy: searchParams.get('groupBy'),
  };
  const [from, setFrom] = useState<Dayjs | null>(null);
  const [to, setTo] = useState<Dayjs | null>(null);
  // ?tab=gl&accountId= (account statement shortcut on the accounts list).
  const urlAccountId = searchParams.get('accountId') ?? undefined;
  const [accountId, setAccountId] = useState<string | undefined>(urlAccountId);
  const [tab] = useUrlTab(REPORT_TAB_KEYS, allBranches ? 'tb' : 'statement');
  useEffect(() => {
    if (urlAccountId) setAccountId(urlAccountId);
  }, [urlAccountId]);
  // Double-clicking a trial balance row opens that account's statement.
  const openStatement = (id: string) => {
    setAccountId(id);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set('tab', 'gl');
      next.set('accountId', id);
      return next;
    }, { replace: true });
  };
  const [partyType, setPartyType] = useState<'CUSTOMER' | 'SUPPLIER' | undefined>(undefined);
  const [partyId, setPartyId] = useState<string | undefined>(undefined);
  const [afterClosing, setAfterClosing] = useState(false);

  const { enabled: costCentersEnabled } = useCostCenters();
  const { data: accounts } = useAccounts();
  const accountOptions = (accounts ?? []).map((a) => ({
    value: a.id,
    label: codeAndName(a),
  }));
  const selectedAccount = (accounts ?? []).find((a) => a.id === accountId);

  const range = {
    from: from?.format('YYYY-MM-DD'),
    to: to?.format('YYYY-MM-DD'),
  };

  // The from/to filters above apply to the trial balance too.
  const tbQuery = useQuery({
    queryKey: ['report-tb', range.from, range.to, afterClosing],
    queryFn: ({ signal }) => journalControllerTrialBalance({ ...range, afterClosing }, { signal }).then((r) => r.data),
    enabled: allBranches,
  });
  const { data: tb, isLoading: tbLoading } = tbQuery;

  // Keyset read (ADR-022 §4): pages of the account's lines, the summary on the first page.
  const glRead = useKeysetQuery<LedgerLine, LedgerSummary>({
    key: ['report-gl', accountId, range.from, range.to],
    fetch: (cursor, signal) =>
      journalControllerGeneralLedger({ accountId, ...range, limit: STATEMENT_PAGE_LIMIT, cursor }, { signal }).then(
        (r) => r.data,
      ),
    enabled: allBranches && !!accountId,
  });

  // Keyset read of a party's lines (ADR-022 §4); the server scopes it to the caller's branches.
  const statementRead = useKeysetQuery<LedgerLine, LedgerSummary>({
    key: ['report-statement', partyType, partyId, range.from, range.to],
    fetch: (cursor, signal) =>
      journalControllerPartyStatement(
        { partyType, partyId, ...range, limit: STATEMENT_PAGE_LIMIT, cursor },
        { signal },
      ).then((r) => r.data),
    enabled: !!partyType && !!partyId,
  });

  // A fiscal year fills the date range (the dates stay editable).
  const { data: years } = useQuery({
    queryKey: ['fiscal-years'],
    queryFn: ({ signal }) => fiscalControllerListYears({ signal }).then((r) => r.data),
  });
  const selectedYear = (years ?? []).find(
    (y) => range.from === y.startDate.slice(0, 10) && range.to === y.endDate.slice(0, 10),
  );

  // Each report shows only the filters it uses; the date range is shared between tabs.
  const dateFilters = (
    <>
      <WinField label={t('reports.fiscalYear')}>
        <Select
          allowClear
          aria-label={t('reports.fiscalYear')}
          placeholder={t('reports.fiscalYear')}
          value={selectedYear?.id}
          onChange={(id?: string) => {
            const y = (years ?? []).find((x) => x.id === id);
            setFrom(y ? dayjs(y.startDate.slice(0, 10)) : null);
            setTo(y ? dayjs(y.endDate.slice(0, 10)) : null);
          }}
          options={(years ?? []).map((y) => ({ value: y.id, label: y.code }))}
        />
      </WinField>
      <WinField label={t('reports.from')} size="date">
        <DatePicker placeholder={t('reports.from')} value={from} onChange={setFrom} aria-label={t('reports.from')} />
      </WinField>
      <WinField label={t('reports.to')} size="date">
        <DatePicker placeholder={t('reports.to')} value={to} onChange={setTo} aria-label={t('reports.to')} />
      </WinField>
    </>
  );
  const printButton = (
    <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
      {t('common.print')}
    </Button>
  );
  // Trial balance column groups: opening, movements, closing — debit / credit each.
  const tbGroup = (prefix: 'opening' | 'period' | 'closing', title: string) => ({
    title,
    children: (['Debit', 'Credit'] as const).map((side) => ({
      title: t(side === 'Debit' ? 'journal.debit' : 'journal.credit'),
      dataIndex: `${prefix}${side}`,
      align: 'right' as const, className: 'num',
      width: 115,
      render: sideCell,
    })),
  });

  const allTabs: TabsProps['items'] = [
    {
      key: 'tb',
      label: t('reports.trialBalance'),
      children: (
        <>
          <ReportCriteria
            actions={
              <>
                {tb && (
                  <Tag color={tb.balanced ? 'green' : 'red'}>
                    {tb.balanced ? t('reports.balanced') : t('reports.unbalanced')}
                  </Tag>
                )}
                {printButton}
                <ExportButtons
                  path="/reports/trial-balance"
                  params={{ ...range, afterClosing: String(afterClosing) }}
                />
              </>
            }
          >
            {dateFilters}
            <WinField label={t('reports.afterClosing')}>
              <Switch checked={afterClosing} onChange={setAfterClosing} aria-label={t('reports.afterClosing')} />
            </WinField>
          </ReportCriteria>
          <div className="report-meta">
            <span>{t('reports.openingNote')}</span>
            {tb?.rows.some((r) => r.kind === 'PRIOR_YEARS') && <span>{t('reports.priorYearsNote')}</span>}
          </div>
          <Table<TrialBalanceRowDto>
            rowKey={(r) => r.accountId || 'prior-years'}
            size="small"
            bordered
            loading={tbLoading}
            dataSource={tb?.rows ?? []}
            locale={tableLocale(tbQuery)}
            pagination={false}
            scroll={{ x: 1000 }}
            rowClassName={(r) => (r.kind ? 'report-row-strong' : '')}
            onRow={(r) =>
              r.kind
                ? {}
                : { onDoubleClick: () => openStatement(r.accountId), style: { cursor: 'pointer' } }
            }
            columns={[
              { title: t('accounts.code'), dataIndex: 'code', width: 90, className: 'col-code' },
              {
                title: t('common.name'),
                key: 'name',
                render: (_: unknown, r: TrialBalanceRowDto) => (r.kind ? t('reports.priorYearsRow') : bothNames(r)),
              },
              tbGroup('opening', t('reports.openingPeriod')),
              tbGroup('period', t('reports.movements')),
              tbGroup('closing', t('reports.closingPeriod')),
            ]}
            summary={() =>
              tb && tb.rows.length > 0 ? (
                <Table.Summary.Row className="report-row-strong">
                  <Table.Summary.Cell index={0} colSpan={2}>
                    {t('journal.total')}
                  </Table.Summary.Cell>
                  {TB_COLUMNS.map((k, i) => (
                    <Table.Summary.Cell key={k} index={i + 1} align="right">
                      <Num>{formatMoney(tb.totals[k], t)}</Num>
                    </Table.Summary.Cell>
                  ))}
                </Table.Summary.Row>
              ) : null
            }
          />
        </>
      ),
    },
    { key: 'is', label: t('reports.incomeStatement'), children: <IncomeStatementTab /> },
    { key: 'bs', label: t('reports.balanceSheet'), children: <BalanceSheetTab /> },
    { key: 'cf', label: t('cashFlow.title'), children: <CashFlowTab /> },
    {
      key: 'gl',
      label: t('reports.generalLedger'),
      children: (
        <>
          <ReportCriteria
            actions={
              accountId && (
                <>
                  {printButton}
                  <ExportButtons path="/reports/general-ledger" params={{ accountId, ...range }} />
                </>
              )
            }
          >
            <WinField label={t('reports.account')}>
              <Select
                  showSearch
                  allowClear
                  optionFilterProp="label"
                  aria-label={t('reports.account')}
                  placeholder={t('reports.account')}
                  style={{ minWidth: 280 }}
                  value={accountId}
                  onChange={(value: string | undefined) => {
                    setAccountId(value);
                    setSearchParams((current) => {
                      const next = new URLSearchParams(current);
                      if (value) next.set('accountId', value);
                      else next.delete('accountId');
                      return next;
                    }, { replace: true });
                  }}
                  options={accountOptions}
                />
            </WinField>
            {dateFilters}
          </ReportCriteria>
          {!accountId ? (
            <div className="report-empty">{t('reports.selectAccount')}</div>
          ) : (
            <>
              {glRead.query.data && selectedAccount && (
                <div className="report-meta">
                  <span>
                    {t('reports.account')}: <strong>{codeAndName(selectedAccount)}</strong>
                  </span>
                  <span>{t('reports.openingNote')}</span>
                </div>
              )}
              <LedgerTable
                summary={glRead.summary}
                rows={glRead.rows}
                loading={glRead.query.isLoading}
                query={glRead.query}
              />
              <LoadMore
                hasMore={glRead.hasMore}
                loading={glRead.loadingMore}
                onLoadMore={glRead.loadMore}
                shown={glRead.rows.length}
              />
            </>
          )}
        </>
      ),
    },
    {
      key: 'statement',
      label: t('reports.partyStatement'),
      children: (
        <>
          <ReportCriteria
            actions={
              partyType &&
              partyId && (
                <>
                  {printButton}
                  <ExportButtons
                    path="/reports/party-statement"
                    params={{ partyType, partyId, ...range }}
                  />
                </>
              )
            }
          >
                <WinField label={t('reports.partyType')}>
                <Select
                  allowClear
                  aria-label={t('reports.partyType')}
                  value={partyType}
                  onChange={(v) => {
                    setPartyType(v);
                    setPartyId(undefined);
                  }}
                  options={[
                    { value: 'CUSTOMER', label: t('reports.customer') },
                    { value: 'SUPPLIER', label: t('reports.supplier') },
                  ]}
                />
                </WinField>
                <WinField label={t('reports.party')}>
                <RemoteSelect
                  queryKey={['parties', 'pick', partyType ?? '']}
                  enabled={!!partyType}
                  fetchOptions={(q, signal) =>
                    partiesControllerList(
                      { partyType, pageSize: PICKER_PAGE_SIZE, ...(q ? { q } : {}) },
                      { signal },
                    ).then((r) =>
                      r.data.items.map((p) => ({
                        value: p.id,
                        label: codeAndName(p),
                      })),
                    )
                  }
                  disabled={!partyType}
                  aria-label={t('reports.party')}
                  placeholder={t('reports.party')}
                  style={{ minWidth: 240 }}
                  value={partyId}
                  onChange={(v) => setPartyId(v)}
                />
                </WinField>
                {dateFilters}
          </ReportCriteria>
          {!partyType || !partyId ? (
            <div className="report-empty">{t('reports.selectParty')}</div>
          ) : (
            <>
              <div className="report-meta">
                <span>{t('reports.openingNote')}</span>
              </div>
              <LedgerTable
                summary={statementRead.summary}
                rows={statementRead.rows}
                loading={statementRead.query.isLoading}
                query={statementRead.query}
                withAccount
              />
              <LoadMore
                hasMore={statementRead.hasMore}
                loading={statementRead.loadingMore}
                onLoadMore={statementRead.loadMore}
                shown={statementRead.rows.length}
              />
            </>
          )}
        </>
      ),
    },
    // Cost centre statement: only while cost centres are on for the company (ADR-024).
    ...(costCentersEnabled
      ? [{ key: 'cc', label: t('costCenters.statement'), children: <CostCenterStatementTab /> }]
      : []),
    {
      key: 'items',
      label: t('reports.itemBalances'),
      children: hasModule('INVENTORY') ? <ItemBalancesTab range={range} dateFilters={dateFilters} printButton={printButton} /> : <ModuleNotEnabled />,
    },
    {
      key: 'aging',
      label: t('reports.aging'),
      children: <AgingTab />,
    },
    { key: 'tax', label: t('reports.taxSummary'), children: <TaxSummaryTab /> },
    {
      key: 'sales',
      label: t('reports.salesSummary'),
      children: hasModule('TRADE') ? (
        <TradeSummaryTab
          kind="sales"
          initial={searchParams.get('tab') === 'sales' ? linkFilters : undefined}
        />
      ) : (
        <ModuleNotEnabled />
      ),
    },
    ...(hasModule('TRADE')
      ? [{ key: 'price-lists', label: t('reports.priceLists'), children: <PriceListsReportTab /> }]
      : []),
    {
      key: 'purchases',
      label: t('reports.purchasesSummary'),
      children: hasModule('TRADE') ? (
        <TradeSummaryTab
          kind="purchases"
          initial={searchParams.get('tab') === 'purchases' ? linkFilters : undefined}
        />
      ) : (
        <ModuleNotEnabled />
      ),
    },
  ];

  // A branch-scoped member sees only the branch reports; a hidden or unknown
  // tab (e.g. ?tab=gl from a shortcut) falls back to the first visible one.
  const visibleReports = (allTabs ?? []).filter((item) => isReportTabAvailable(String(item.key), allBranches));
  const activeReport =
    visibleReports.find((item) => item.key === tab) ?? visibleReports[0];

  return (
    <div>
      <PageHeader title={String(activeReport?.label ?? t('reports.title'))} />
      <Card>
        {activeReport?.children && <Fragment key={activeReport.key}>{activeReport.children}</Fragment>}
        {!allBranches && (
          <div className="report-meta">
            <span>{t('reports.branchScopedNote')}</span>
          </div>
        )}
      </Card>
    </div>
  );
}
