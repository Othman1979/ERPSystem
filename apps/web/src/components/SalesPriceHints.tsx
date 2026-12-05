import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { apiFetchData } from '@erp/api-client';
import { displayName } from '../i18n/displayName';
import type { SalesFormLine } from '../pages/sales/salesLines';

type HintLine = SalesFormLine & { key: number };

interface PriceHint {
  unitPrice: string;
  unitPriceInclTax: string;
  invoiceDate: string;
  invoiceNo: string | null;
  customer: { code: string; nameAr: string };
}

interface PriceHintsRow {
  itemId: string;
  itemUnitId: string | null;
  lastSale: PriceHint | null;
  lastSaleToCustomer: PriceHint | null;
}

export function SalesPriceHints({
  lines,
  customerId,
  itemLabel,
}: {
  lines: readonly HintLine[];
  customerId?: string;
  itemLabel: (itemId: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const requestLines = useMemo(
    () => lines.flatMap((line) => line.itemId ? [{ itemId: line.itemId, ...(line.itemUnitId ? { itemUnitId: line.itemUnitId } : {}) }] : []),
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
  if (requestLines.length === 0) return null;
  const prices = new Map((query.data?.lines ?? []).map((row) => [`${row.itemId}:${row.itemUnitId ?? ''}`, row]));
  const rowKey = (line: SalesFormLine) => `${line.itemId}:${line.itemUnitId ?? ''}`;
  const hintText = (hint: PriceHint | null) =>
    hint
      ? t('sales.priceHints.record', {
          price: hint.unitPrice,
          inclusive: hint.unitPriceInclTax,
          date: hint.invoiceDate,
          invoice: hint.invoiceNo ?? '—',
          customer: `${hint.customer.code} — ${displayName({ nameAr: hint.customer.nameAr }, i18n.language)}`,
        })
      : t('sales.priceHints.none');
  return (
    <div className="sales-price-hints" aria-label={t('sales.priceHints.title')}>
      <Typography.Text strong>{t('sales.priceHints.title')}</Typography.Text>
      {lines.filter((line) => line.itemId).map((line, index) => {
        const row = prices.get(rowKey(line));
        return (
          <div key={`${line.key}-${index}`}>
            <Typography.Text>{itemLabel(line.itemId!)} — {t('sales.priceHints.lastSale')}: {hintText(row?.lastSale ?? null)}</Typography.Text>
            {customerId && (
              <div>
                <Typography.Text type="secondary">
                  {t('sales.priceHints.lastSaleToCustomer')}: {hintText(row?.lastSaleToCustomer ?? null)}
                </Typography.Text>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
