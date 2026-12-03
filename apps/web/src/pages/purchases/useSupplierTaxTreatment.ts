import { useQuery } from '@tanstack/react-query';
import { partiesControllerGet } from '@erp/api-client';

export function useSupplierTaxTreatment(supplierId: string | undefined) {
  const query = useQuery({
    queryKey: ['party-supplier-tax-treatment', supplierId],
    queryFn: ({ signal }) =>
      partiesControllerGet(supplierId!, { signal }).then((response) => response.data.supplierTaxTreatment),
    enabled: !!supplierId,
  });
  return query.data;
}
