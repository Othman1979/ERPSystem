import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContext } from '../../common/cls/cls.types.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';

interface InvoiceListQuery {
  open?: string;
  customerId?: string;
  supplierId?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
  paymentType?: string;
  from?: string;
  to?: string;
  purchaseOrderId?: string;
}

/** Returns true when a TRADE-disabled tenant is using Treasury's narrow invoice lookup. */
export function treasuryOpenInvoiceListOnly(
  query: InvoiceListQuery,
  partyField: 'customerId' | 'supplierId',
): boolean {
  const modules = ClsServiceManager.getClsService<RequestContext>().get('modules');
  if (modules?.has('TRADE')) return false;

  const partyId = query[partyField];
  const isTreasuryQuery =
    query.open === 'true' &&
    !!partyId &&
    query.sort === 'invoiceDate' &&
    query.page !== undefined &&
    query.pageSize === 100 &&
    query.q === undefined &&
    query.status === undefined &&
    query.paymentType === undefined &&
    query.from === undefined &&
    query.to === undefined &&
    query.purchaseOrderId === undefined;

  if (!isTreasuryQuery) {
    throw new DomainError(ErrorCode.MODULE_NOT_ENABLED, 'The TRADE module is not enabled for this tenant');
  }
  return true;
}
