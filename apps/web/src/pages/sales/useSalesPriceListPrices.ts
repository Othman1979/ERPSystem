import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetchData } from '@erp/api-client';
import type { SalesFormLine } from './salesLines';

interface ResolvedItem {
  itemId: string;
  units: { itemUnitId: string | null; price: string | null; source: string | null }[];
}

export function useSalesPriceListPrices(
  priceListId: string | undefined,
  priceListActive: boolean,
  lines: readonly SalesFormLine[],
) {
  const itemIds = useMemo(
    () => [...new Set(lines.flatMap((line) => line.itemId ? [line.itemId] : []))].sort(),
    [lines],
  );
  const [debouncedIds, setDebouncedIds] = useState<string[]>(itemIds);
  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedIds(itemIds), 250);
    return () => window.clearTimeout(timeout);
  }, [itemIds]);
  const query = useQuery({
    queryKey: ['price-list-resolution', priceListId, debouncedIds],
    enabled: !!priceListId && priceListActive && debouncedIds.length > 0,
    queryFn: ({ signal }) =>
      apiFetchData<ResolvedItem[]>(
        `/api/v1/price-lists/${priceListId}/item-prices?itemIds=${debouncedIds.join(',')}`,
        { signal },
      ),
  });
  const prices = useMemo(() => {
    const result = new Map<string, Map<string, string | null>>();
    for (const item of query.data ?? []) {
      result.set(item.itemId, new Map(item.units.map((unit) => [unit.itemUnitId ?? '', unit.price])));
    }
    return result;
  }, [query.data]);
  return { prices, isLoading: query.isLoading };
}
