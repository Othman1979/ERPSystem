import { useQuery } from '@tanstack/react-query';
import { partiesControllerGet } from '@erp/api-client';

export function useCustomerTaxTreatment(customerId: string | undefined) {
  const query = useQuery({
    queryKey: ['party-tax-treatment', customerId],
    queryFn: ({ signal }) =>
      partiesControllerGet(customerId!, { signal }).then((response) => response.data.taxTreatment),
    enabled: !!customerId,
  });
  return query.data;
}
