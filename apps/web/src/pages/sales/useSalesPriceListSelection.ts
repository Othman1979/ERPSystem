import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetchData, partiesControllerGet } from '@erp/api-client';

export interface SalesPriceList {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isActive: boolean;
}

export function useSalesPriceListSelection(initialId: string | null | undefined, customerId?: string) {
  const [priceListId, setPriceListId] = useState<string | undefined>(initialId ?? undefined);
  const manuallyChanged = useRef(false);
  const previousCustomerId = useRef(customerId);
  const lists = useQuery({
    queryKey: ['price-lists'],
    queryFn: ({ signal }) => apiFetchData<SalesPriceList[]>('/api/v1/price-lists', { signal }),
  });
  const customer = useQuery({
    queryKey: ['party-price-list-default', customerId],
    enabled: !!customerId,
    queryFn: ({ signal }) => partiesControllerGet(customerId!, { signal }).then((response) => response.data),
  });
  useEffect(() => {
    if (previousCustomerId.current !== customerId) {
      previousCustomerId.current = customerId;
      if (!manuallyChanged.current) {
        const retail = lists.data?.find((list) => list.code === 'RETAIL');
        setPriceListId(customer.data?.defaultPriceListId ?? retail?.id);
      }
      return;
    }
    if (initialId && !priceListId && !manuallyChanged.current) {
      setPriceListId(initialId);
      return;
    }
    if (!initialId && !priceListId && lists.data) {
      const retail = lists.data.find((list) => list.code === 'RETAIL');
      setPriceListId(customer.data?.defaultPriceListId ?? retail?.id);
    }
  }, [customer.data?.defaultPriceListId, customerId, initialId, lists.data, priceListId]);
  return {
    priceListId,
    setPriceListId: (id: string | undefined) => {
      manuallyChanged.current = true;
      setPriceListId(id);
    },
    lists: (lists.data ?? []).filter((list) => list.isActive || list.id === initialId),
    selected: lists.data?.find((list) => list.id === priceListId),
  };
}
