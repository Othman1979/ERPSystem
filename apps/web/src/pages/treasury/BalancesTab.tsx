import { useQuery } from '@tanstack/react-query';
import { Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  treasuryControllerCashBalances,
  type CashBalanceRowDto,
  type CashBalanceRowDtoKind,
} from '@erp/api-client';
import { Num } from '../../components/Num';
import { tableLocale } from '../../components/QueryState';
import { amountCell } from '../../format/cells';
import { formatMoney } from '../../format/number';
import { codeAndName } from '../../i18n/displayName';
import { LIVE_REFRESH_MS } from '../../liveRefresh';

type BalanceRow = CashBalanceRowDto;

/**
 * Phase 6: balance of each cash box and bank account — computed from the same
 * posted journal lines as the trial balance, so the two always agree.
 */
export function BalancesTab() {
  const { t } = useTranslation();
  const listQuery = useQuery({
    queryKey: ['treasury-balances'],
    queryFn: ({ signal }) =>
      treasuryControllerCashBalances({ signal }).then((r) => r.data),
    refetchInterval: LIVE_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const { data, isLoading } = listQuery;

  return (
    <Table
      rowKey={(r) => `${r.kind}:${r.id}`}
      size="small"
      loading={isLoading}
      dataSource={data?.rows ?? []}
      locale={tableLocale(listQuery)}
      pagination={false}
      columns={[
        {
          title: '',
          dataIndex: 'kind',
          width: 90,
          render: (k: CashBalanceRowDtoKind) => (
            <Tag color={k === 'CASH_BOX' ? 'green' : k === 'BANK_ACCOUNT' ? 'blue' : 'default'}>{t(`treasury.kind_${k}`)}</Tag>
          ),
        },
        { title: t('treasury.name'), dataIndex: 'name' },
        { title: t('treasury.linkedAccount'), render: (_: unknown, r: BalanceRow) => codeAndName(r.account) },
        { title: t('treasury.balance'), dataIndex: 'balance', width: 150, align: 'right' as const, className: 'num', render: amountCell },
      ]}
      summary={() => (
        <Table.Summary.Row>
          <Table.Summary.Cell index={0} colSpan={3}>
            <Typography.Text strong>{t('treasury.total')}</Typography.Text>
          </Table.Summary.Cell>
          <Table.Summary.Cell index={1} align="right">
            <Typography.Text strong>
              <Num>{formatMoney(data?.total, t)}</Num>
            </Typography.Text>
          </Table.Summary.Cell>
        </Table.Summary.Row>
      )}
     scroll={{ x: 'max-content' }}/>
  );
}
