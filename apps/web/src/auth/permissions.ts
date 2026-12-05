/**
 * Permission codes the web checks with `useAuth().can(...)`. They mirror
 * apps/api/src/common/permissions/permissions.ts (the API is the authority:
 * GET /me lists the codes the caller's role has in the active tenant, and the
 * guards enforce them). Only the codes the web uses are listed here.
 */
export const PERMISSIONS = {
  TENANT_READ: 'tenant.read',
  ACCOUNT_MANAGE: 'account.manage',
  PARTIES_MANAGE: 'parties.manage',
  /** Manage items, and with them their bills of materials (ADR-031 §9). */
  ITEM_MANAGE: 'item.manage',
  USER_MANAGE: 'user.manage',
  COMPANY_MANAGE: 'company.manage',
  SETTINGS_MANAGE: 'settings.manage',
  JOURNAL_MANAGE: 'journal.manage',
  JOURNAL_POST: 'journal.post',
  JOURNAL_UNPOST: 'journal.unpost',
  SALES_MANAGE: 'sales.manage',
  SALES_RETURN: 'sales.return',
  PURCHASE_MANAGE: 'purchase.manage',
  PURCHASE_RETURN: 'purchase.return',
  /** Create, edit and submit purchase requests (ADR-025 §13). */
  PURCHASE_REQUEST_MANAGE: 'purchase_request.manage',
  TREASURY_MANAGE: 'treasury.manage',
  TREASURY_UNPOST: 'treasury.unpost',
  DOCUMENT_UNLOCK: 'document.unlock',
  PAYROLL_VIEW: 'payroll.view',
  PAYROLL_MANAGE: 'payroll.manage',
  PAYROLL_LEAVE_APPROVE: 'payroll.leave.approve',
  PAYROLL_POST: 'payroll.post',
  EINVOICE_MANAGE: 'einvoice.manage',
  REPORTS_VIEW: 'reports.view',
  COST_CENTER_MANAGE: 'cost_center.manage',
  PRICE_MANAGE: 'price.manage',
  // Purchase permissions per member (ADR-024 §3); an owner holds all three.
  PURCHASE_DIRECT: 'purchase.direct',
  PURCHASE_APPROVE: 'purchase.approve',
  /** Approve sales orders and invoice prices below the order (ADR-027 §6, §4); with a limit like purchase.approve. */
  SALES_APPROVE: 'sales.approve',
  STOCK_ISSUE_WITHOUT_REQUEST: 'stock.issue_without_request',
  /** Post stock movements, e.g. the issue note of an approved issue request (ADR-026 §9). */
  STOCK_MOVEMENT: 'stock.movement',
  CONSIGNMENT_RECEIVE: 'consignment.receive',
  CONSIGNMENT_SETTLE: 'consignment.settle',
  CONSIGNMENT_PRICE: 'consignment.price',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export type TenantModule = 'INVENTORY' | 'TRADE' | 'PAYROLL';
