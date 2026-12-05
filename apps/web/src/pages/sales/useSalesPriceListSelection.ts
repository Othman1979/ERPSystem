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
  const restoredForCustomer = useRef<string | null | undefined>(undefined);
  const pendingDefaultForCustomer = useRef<string | null | undefined>(initialId ? undefined : customerId ?? null);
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
    const retail = lists.data?.find((list) => list.code === 'RETAIL' && list.isActive);
    if (previousCustomerId.current !== customerId) {
      previousCustomerId.current = customerId;
      const restoredCustomerId = restoredForCustomer.current;
      restoredForCustomer.current = undefined;
      if (restoredCustomerId !== undefined && restoredCustomerId === (customerId ?? null)) {
        pendingDefaultForCustomer.current = undefined;
        return;
      }
      manuallyChanged.current = false;
      pendingDefaultForCustomer.current = customerId ?? null;
      if (!customerId) {
        pendingDefaultForCustomer.current = undefined;
        if (retail) setPriceListId(retail.id);
      }
      return;
    }
    const pendingCustomerId = pendingDefaultForCustomer.current;
    if (pendingCustomerId === null && !customerId && lists.data) {
      setPriceListId(retail?.id);
      pendingDefaultForCustomer.current = undefined;
      return;
    }
    if (
      pendingCustomerId &&
      pendingCustomerId === customerId &&
      customer.data?.id === pendingCustomerId &&
      lists.data &&
      !manuallyChanged.current
    ) {
      const defaultList = lists.data.find(
        (list) => list.id === customer.data?.defaultPriceListId && list.isActive,
      );
      setPriceListId(defaultList?.id ?? retail?.id);
      pendingDefaultForCustomer.current = undefined;
      return;
    }
    if (!initialId && !priceListId && lists.data && !customerId && !manuallyChanged.current) {
      setPriceListId(retail?.id);
    }
  }, [customer.data?.defaultPriceListId, customer.data?.id, customerId, initialId, lists.data, priceListId]);
  return {
    priceListId,
    setPriceListId: (id: string | undefined, options?: { forCustomerId: string | null }) => {
      manuallyChanged.current = true;
      pendingDefaultForCustomer.current = undefined;
      restoredForCustomer.current = options?.forCustomerId;
      setPriceListId(id);
    },
    lists: (lists.data ?? []).filter((list) => list.isActive || list.id === initialId),
    selected: lists.data?.find((list) => list.id === priceListId),
  };
}
