import { Button, Typography } from 'antd';
import { apiFetchData } from '@erp/api-client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatAmount } from '../format/number';
import { formatDate } from '../format/date';
import { LineHintPopover } from './LineHintPopover';

export interface PriceHintRequestLine {
  itemId?: string;
  itemUnitId?: string;
}

interface PriceHistory {
  unitPrice: string;
  unitPriceInclTax: string;
  date: string;
  supplierName: string;
  supplierNameEn: string | null;
  invoiceDocNo: string | null;
}

export interface PurchasePriceHintLine {
  itemId: string;
  itemUnitId: string | null;
  lastPurchase: PriceHistory | null;
  lastFromSupplier: PriceHistory | null;
  avgCost: string | null;
}

interface PriceHintsResponse {
  lines: PurchasePriceHintLine[];
}

interface PriceHintsContextValue {
  supplierId?: string;
  warehouseId?: string;
  byLine: Map<string, PurchasePriceHintLine>;
  loading: boolean;
}

const PriceHintsContext = createContext<PriceHintsContextValue | null>(null);
const lineKey = (itemId: string, itemUnitId?: string | null) => `${itemId}:${itemUnitId ?? ''}`;

export function PurchasePriceHintsProvider({
  lines,
  supplierId,
  warehouseId,
  children,
}: {
  lines: readonly PriceHintRequestLine[];
  supplierId?: string;
  warehouseId?: string;
  children: ReactNode;
}) {
  const queryLines = useMemo(
    () => lines.filter((line): line is { itemId: string; itemUnitId?: string } => !!line.itemId)
      .map(({ itemId, itemUnitId }) => ({ itemId, ...(itemUnitId ? { itemUnitId } : {}) })),
    [lines],
  );
  const query = useQuery({
    queryKey: ['purchase-price-hints', queryLines, supplierId ?? null, warehouseId ?? null],
    enabled: queryLines.length > 0,
    queryFn: ({ signal }) =>
      apiFetchData<PriceHintsResponse>('/api/v1/purchases/price-hints', {
        method: 'POST',
        body: JSON.stringify({
          lines: queryLines,
          ...(supplierId ? { supplierId } : {}),
          ...(warehouseId ? { warehouseId } : {}),
        }),
        headers: { 'Content-Type': 'application/json' },
        signal,
      }),
  });
  const value = useMemo(
    () => ({
      supplierId,
      warehouseId,
      byLine: new Map((query.data?.lines ?? []).map((line) => [lineKey(line.itemId, line.itemUnitId), line])),
      loading: query.isFetching,
    }),
    [query.data, query.isFetching, supplierId, warehouseId],
  );
  return <PriceHintsContext.Provider value={value}>{children}</PriceHintsContext.Provider>;
}

export function PurchasePriceHint({
  itemId,
  itemUnitId,
  supplierId,
  warehouseId,
  showSupplier = true,
  pricesIncludeTax,
  onUseLastPurchase,
  children,
}: {
  itemId?: string;
  itemUnitId?: string;
  supplierId?: string;
  warehouseId?: string;
  showSupplier?: boolean;
  pricesIncludeTax?: boolean;
  onUseLastPurchase?: (price: string) => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const context = useContext(PriceHintsContext);
  let content: ReactNode = null;
  if (itemId && context && context.supplierId === supplierId && context.warehouseId === warehouseId) {
    const hint = context.byLine.get(lineKey(itemId, itemUnitId));
    if (!hint) {
      if (context.loading) content = <Typography.Text type="secondary">{t('procurement.priceHints.loading')}</Typography.Text>;
    } else {
      const supplierName = (history: PriceHistory) =>
        i18n.language.startsWith('en') ? history.supplierNameEn || history.supplierName : history.supplierName;
      const parts = [
        hint.lastPurchase
          ? t('procurement.priceHints.lastPurchase', {
              price: formatAmount(hint.lastPurchase.unitPrice),
              date: formatDate(hint.lastPurchase.date),
              supplier: supplierName(hint.lastPurchase),
            })
          : t('procurement.priceHints.noPurchase'),
      ];
      if (showSupplier && supplierId) {
        parts.push(
          hint.lastFromSupplier
            ? t('procurement.priceHints.lastFromSupplier', {
                price: formatAmount(hint.lastFromSupplier.unitPrice),
                date: formatDate(hint.lastFromSupplier.date),
              })
            : t('procurement.priceHints.noSupplierHistory'),
        );
      }
      parts.push(
        hint.avgCost === null
          ? t('procurement.priceHints.noAverageCost')
          : t('procurement.priceHints.averageCost', { price: formatAmount(hint.avgCost) }),
      );
      const usePrice =
        hint.lastPurchase && pricesIncludeTax !== undefined
          ? pricesIncludeTax
            ? hint.lastPurchase.unitPriceInclTax
            : hint.lastPurchase.unitPrice
          : undefined;
      content = (
        <div className="purchase-price-hint" data-testid="purchase-price-hint">
          <Typography.Text type="secondary">{parts.join(' · ')}</Typography.Text>
          {onUseLastPurchase && usePrice !== undefined && (
            <Button
              type="link"
              size="small"
              onClick={() => onUseLastPurchase(usePrice)}
              aria-label={t('procurement.priceHints.useLastPurchase')}
            >
              {t('procurement.priceHints.useLastPurchase')}
            </Button>
          )}
        </div>
      );
    }
  }
  return (
    <LineHintPopover content={content}>{children}</LineHintPopover>
  );
}
