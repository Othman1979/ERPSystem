import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { apiFetchData } from '@erp/api-client';
import { displayName } from '../i18n/displayName';
import { formatDate } from '../format/date';
import { formatAmount } from '../format/number';
import type { SalesFormLine } from '../pages/sales/salesLines';
import { LineHintPopover } from './LineHintPopover';

interface PriceHint {
  unitPrice: string;
  unitPriceInclTax: string;
  invoiceDate: string;
  invoiceNo: string | null;
  customer: { code: string; nameAr: string; nameEn: string | null };
}

interface PriceHintsRow {
  itemId: string;
  itemUnitId: string | null;
  lastSale: PriceHint | null;
  lastSaleToCustomer: PriceHint | null;
}

interface PriceHintsContextValue {
  customerId?: string;
  byLine: Map<string, PriceHintsRow>;
  loading: boolean;
}

const PriceHintsContext = createContext<PriceHintsContextValue | null>(null);
const lineKey = (itemId: string, itemUnitId?: string | null) => `${itemId}:${itemUnitId ?? ''}`;

export function SalesPriceHintsProvider({
  lines,
  customerId,
  children,
}: {
  lines: readonly SalesFormLine[];
  customerId?: string;
  children: ReactNode;
}) {
  const requestLines = useMemo(
    () =>
      lines.flatMap((line) =>
        line.itemId ? [{ itemId: line.itemId, ...(line.itemUnitId ? { itemUnitId: line.itemUnitId } : {}) }] : [],
      ),
    [lines],
  );
  const requestKey = JSON.stringify(requestLines);
  const [debounced, setDebounced] = useState(requestKey);
  useEffect(() => {
    const timeout = window.setTimeout(() => setDebounced(requestKey), 250);
    return () => window.clearTimeout(timeout);
  }, [requestKey]);
  const query = useQuery({
    queryKey: ['sales-price-hints', customerId ?? null, debounced],
    enabled: requestLines.length > 0 && debounced === requestKey,
    queryFn: ({ signal }) =>
      apiFetchData<{ lines: PriceHintsRow[] }>('/api/v1/sales/price-hints', {
        method: 'POST',
        body: JSON.stringify({ lines: requestLines, ...(customerId ? { customerId } : {}) }),
        headers: { 'Content-Type': 'application/json' },
        signal,
      }),
    staleTime: 30_000,
  });
  const value = useMemo(
    () => ({
      customerId,
      byLine: new Map((query.data?.lines ?? []).map((line) => [lineKey(line.itemId, line.itemUnitId), line])),
      loading: query.isFetching,
    }),
    [customerId, query.data, query.isFetching],
  );
  return <PriceHintsContext.Provider value={value}>{children}</PriceHintsContext.Provider>;
}

export function SalesPriceHint({
  itemId,
  itemUnitId,
  customerId,
  pricesIncludeTax = false,
  children,
}: {
  itemId?: string;
  itemUnitId?: string;
  customerId?: string;
  pricesIncludeTax?: boolean;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const context = useContext(PriceHintsContext);
  let content: ReactNode = null;
  if (itemId && context && context.customerId === customerId) {
    const row = context.byLine.get(lineKey(itemId, itemUnitId));
    if (!row) {
      if (context.loading) content = <Typography.Text type="secondary">{t('sales.priceHints.loading')}</Typography.Text>;
    } else {
      const formatHint = (hint: PriceHint) =>
        t('sales.priceHints.lastSaleRecord', {
          price: formatAmount(pricesIncludeTax ? hint.unitPriceInclTax : hint.unitPrice),
          date: formatDate(hint.invoiceDate),
          customer: `${hint.customer.code} — ${displayName(hint.customer, i18n.language)}`,
        });
      const parts: string[] = [];
      if (row.lastSale) parts.push(formatHint(row.lastSale));
      if (customerId) {
        parts.push(
          row.lastSaleToCustomer
            ? t('sales.priceHints.lastSaleToCustomerRecord', {
                price: formatAmount(
                  pricesIncludeTax ? row.lastSaleToCustomer.unitPriceInclTax : row.lastSaleToCustomer.unitPrice,
                ),
                date: formatDate(row.lastSaleToCustomer.invoiceDate),
              })
            : t('sales.priceHints.noCustomerHistory'),
        );
      }
      if (parts.length > 0) {
        content = (
          <div className="sales-price-hint" data-testid="sales-price-hint">
            <Typography.Text type="secondary">{parts.join(' • ')}</Typography.Text>
          </div>
        );
      }
    }
  }
  return (
    <LineHintPopover content={content}>{children}</LineHintPopover>
  );
}
