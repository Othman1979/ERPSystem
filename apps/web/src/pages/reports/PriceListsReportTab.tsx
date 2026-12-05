import { useQuery } from '@tanstack/react-query';
import { Input, Select, Space, Switch, Table } from 'antd';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetchData } from '@erp/api-client';
import { ExportButtons } from '../../components/ExportButtons';
import { ReportCriteria, WinField } from '../../components/WinForm';
import { tableLocale } from '../../components/QueryState';
import { Num } from '../../components/Num';
import { useAuth } from '../../auth/AuthContext';
import { bothNames, displayName } from '../../i18n/displayName';

type PriceListOption = { id: string; code: string; nameAr: string; nameEn?: string | null };
type ItemGroupOption = { id: string; code: string; nameAr: string; nameEn?: string | null };
type ReportPrice = {
  priceListId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  price: string | null;
};
type ReportUnit = { unitId: string; code: string; nameAr: string; nameEn?: string | null; prices: ReportPrice[] };
type ReportItem = {
  itemId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  itemGroup: ItemGroupOption | null;
  baseUnit: { id: string; code: string; nameAr: string; nameEn?: string | null };
  prices: ReportPrice[];
  units?: ReportUnit[];
};
type PriceListsReport = {
  items: ReportItem[];
  priceLists: PriceListOption[];
  page: number;
  pageSize: number;
  total: number;
};
type PriceRow = {
  key: string;
  item: ReportItem;
  unitCode: string;
  unitNameAr: string;
  unitNameEn?: string | null;
  prices: ReportPrice[];
};

export function PriceListsReportTab() {
  const { t, i18n } = useTranslation();
  const { hasModule } = useAuth();
  const [priceListIds, setPriceListIds] = useState<string[]>([]);
  const [itemGroupId, setItemGroupId] = useState<string>();
  const [search, setSearch] = useState('');
  const [includeInactiveItems, setIncludeInactiveItems] = useState(false);
  const [includeUnits, setIncludeUnits] = useState(false);
  const [page, setPage] = useState(1);

  const listsQuery = useQuery({
    queryKey: ['price-lists'],
    queryFn: ({ signal }) => apiFetchData<PriceListOption[]>('/api/v1/price-lists', { signal }),
  });
  const groupsQuery = useQuery({
    queryKey: ['item-groups'],
    enabled: hasModule('INVENTORY'),
    queryFn: ({ signal }) => apiFetchData<ItemGroupOption[]>('/api/v1/item-groups', { signal }),
  });
  const params = useMemo(
    () => ({
      ...(priceListIds.length ? { priceListIds: priceListIds.join(',') } : {}),
      ...(itemGroupId ? { itemGroupId } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
      includeInactiveItems: String(includeInactiveItems),
      includeUnits: String(includeUnits),
      page: String(page),
      pageSize: '50',
    }),
    [priceListIds, itemGroupId, search, includeInactiveItems, includeUnits, page],
  );
  const reportQuery = useQuery({
    queryKey: ['reports', 'price-lists', params],
    queryFn: ({ signal }) =>
      apiFetchData<PriceListsReport>(`/api/v1/reports/price-lists?${new URLSearchParams(params)}`, { signal }),
  });
  const rows = (reportQuery.data?.items ?? []).flatMap((item): PriceRow[] => [
    {
      key: `${item.itemId}:${item.baseUnit.id}`,
      item,
      unitCode: item.baseUnit.code,
      unitNameAr: item.baseUnit.nameAr,
      unitNameEn: item.baseUnit.nameEn,
      prices: item.prices,
    },
    ...(item.units ?? []).map((unit) => ({
      key: `${item.itemId}:${unit.unitId}`,
      item,
      unitCode: unit.code,
      unitNameAr: unit.nameAr,
      unitNameEn: unit.nameEn,
      prices: unit.prices,
    })),
  ]);
  const lists = reportQuery.data?.priceLists ?? listsQuery.data ?? [];
  const columns = [
    {
      title: t('items.code'),
      dataIndex: ['item', 'code'],
      width: 100,
    },
    {
      title: t('common.name'),
      key: 'item',
      render: (_: unknown, row: PriceRow) => bothNames(row.item),
    },
    {
      title: t('items.group'),
      key: 'group',
      render: (_: unknown, row: PriceRow) =>
        row.item.itemGroup ? `${row.item.itemGroup.code} — ${displayName(row.item.itemGroup, i18n.language)}` : '—',
    },
    {
      title: t('items.unit'),
      key: 'unit',
      render: (_: unknown, row: PriceRow) => `${row.unitCode} — ${displayName({ nameAr: row.unitNameAr, nameEn: row.unitNameEn }, i18n.language)}`,
    },
    ...lists.map((list) => ({
      title: displayName(list, i18n.language),
      key: list.id,
      align: 'right' as const,
      render: (_: unknown, row: PriceRow) => {
        const price = row.prices.find((entry) => entry.priceListId === list.id)?.price;
        return price == null ? '—' : <Num>{price}</Num>;
      },
    })),
  ];

  return (
    <>
      <ReportCriteria
        actions={
          <ExportButtons
            path="/reports/price-lists"
            params={{
              ...(priceListIds.length ? { priceListIds: priceListIds.join(',') } : {}),
              ...(itemGroupId ? { itemGroupId } : {}),
              ...(search.trim() ? { search: search.trim() } : {}),
              includeInactiveItems: String(includeInactiveItems),
              includeUnits: String(includeUnits),
            }}
          />
        }
      >
        <WinField label={t('reports.priceLists')}>
          <Select
            mode="multiple"
            allowClear
            value={priceListIds}
            onChange={(value: string[]) => {
              setPriceListIds(value);
              setPage(1);
            }}
            options={(listsQuery.data ?? []).map((list) => ({
              value: list.id,
              label: `${list.code} — ${displayName(list, i18n.language)}`,
            }))}
            style={{ minWidth: 240 }}
          />
        </WinField>
        {hasModule('INVENTORY') && (
          <WinField label={t('items.group')}>
            <Select
              allowClear
              value={itemGroupId}
              onChange={(value) => {
                setItemGroupId(value);
                setPage(1);
              }}
              options={(groupsQuery.data ?? []).map((group) => ({
                value: group.id,
                label: `${group.code} — ${displayName(group, i18n.language)}`,
              }))}
              style={{ minWidth: 180 }}
            />
          </WinField>
        )}
        <WinField label={t('common.search')}>
          <Input
            allowClear
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            style={{ width: 220 }}
          />
        </WinField>
        <Space wrap>
          <Switch checked={includeInactiveItems} onChange={setIncludeInactiveItems} />
          <span>{t('reports.includeInactiveItems')}</span>
          <Switch checked={includeUnits} onChange={setIncludeUnits} />
          <span>{t('reports.includeItemUnits')}</span>
        </Space>
      </ReportCriteria>
      <Table<PriceRow>
        rowKey="key"
        size="small"
        bordered
        loading={reportQuery.isLoading}
        dataSource={rows}
        locale={tableLocale(reportQuery)}
        columns={columns}
        scroll={{ x: 1000 }}
        pagination={{
          current: reportQuery.data?.page ?? page,
          pageSize: reportQuery.data?.pageSize ?? 50,
          total: reportQuery.data?.total ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
      />
    </>
  );
}
