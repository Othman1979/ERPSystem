import { Injectable } from '@nestjs/common';
import { currentCompanySqlFilter } from '../../common/cls/current-company.js';
import { Decimal, round3, sum } from '../../common/decimal/decimal.utils.js';
import { assertBranchAllowed, assertWarehouseBranchAllowed, branchWhere } from '../../common/branch/branch-context.js';
import { findPage } from '../../common/paging/find-page.js';
import { withLineCounts } from '../../common/paging/line-counts.js';
import { orderByOf, pageWindow } from '../../common/paging/page-query.dto.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { DocumentSupportService } from '../shared/document-support.service.js';
import {
  dayKey,
  foldMonths,
  itemRefs,
  partyRefs,
  summaryRow,
  taxRows,
  type DocumentSummaryRow,
  type SummaryGroupBy,
  type SummaryRange,
} from '../shared/document-summary.js';
import { PostingService, type JournalLineInput } from '../journal/posting.service.js';
import { lineDescription } from '../journal/line-description.js';
import { StockLedgerService } from '../inventory/stock-ledger.service.js';
import type { CreatePurchaseReturnDto, ListPurchaseReturnsQueryDto } from './dto/purchases.dto.js';
import { POSTING_TX_OPTIONS } from '../../prisma/transaction-options.js';
import { computeReturnLines, returnedByLine } from '../shared/return-lines.js';
import { assertRefundType } from '../shared/refund-type.js';
import { stockWriteOffLines } from '../shared/stock-write-off.js';
import { GoodsNotesService } from '../goods-notes/goods-notes.service.js';
import { CostCentersService } from '../cost-centers/cost-centers.service.js';
import { clearedThrough } from '../shared/receipt-clearing.js';

const SOURCE = 'PURCHASE_RETURN';

/**
 * ADR-016 §5 (owner, 2026-11-14): a purchase return's goods leave from the
 * original invoice's warehouse, where they came in (a GRN-billed invoice
 * already names its GRN's warehouse). Omitted, the warehouse is the
 * invoice's. A service-only invoice has none (owner decision 2026-11-14):
 * its return has none either, moves no goods and is only financial; naming
 * a warehouse for it is refused like any other mismatch.
 */
async function returnWarehouse(
  tx: Prisma.TransactionClient,
  companyId: bigint,
  invoiceWarehouseId: bigint | null,
  given: string | undefined,
): Promise<bigint | null> {
  const id = given !== undefined ? BigInt(given) : invoiceWarehouseId;
  if (id === null) return null;
  // Exists in this company first: another tenant's id answers 404, as everywhere.
  const warehouse = await tx.warehouse.findFirst({ where: { companyId, id, isActive: true }, select: { id: true } });
  if (!warehouse) throw DomainError.notFound('Warehouse', id.toString());
  assertReturnWarehouse(invoiceWarehouseId, warehouse.id);
  return warehouse.id;
}

/**
 * ADR-016 §5: the return's warehouse is the invoice's, and none when the
 * invoice has none (a service-only invoice). One check for create and post,
 * so a draft saved before a rule cannot post what create now refuses.
 */
function assertReturnWarehouse(invoiceWarehouseId: bigint | null, warehouseId: bigint | null): void {
  if (invoiceWarehouseId !== warehouseId) {
    throw new DomainError(
      ErrorCode.RETURN_WAREHOUSE_MISMATCH,
      invoiceWarehouseId === null
        ? 'The original invoice has no warehouse, so its return names none'
        : "A purchase return leaves from the original invoice's warehouse",
      { warehouseId: warehouseId?.toString() ?? null, invoiceWarehouseId: invoiceWarehouseId?.toString() ?? null },
    );
  }
}

/**
 * A return without a warehouse moves no goods, so none of its items may be
 * stocked (a service-only invoice holds service items only; this guards an
 * item whose kind changed since).
 */
function assertNoStockWithoutWarehouse(warehouseId: bigint | null, stockItems: Set<bigint>): void {
  if (warehouseId === null && stockItems.size > 0) {
    throw new DomainError(
      ErrorCode.RETURN_WAREHOUSE_REQUIRED,
      'A return of stocked items needs the warehouse they leave from',
      { itemIds: [...stockItems].map(String) },
    );
  }
}

/**
 * Purchase returns linked to a posted invoice (§7.7, §8.4, §9.5). Return qty
 * is in BASE units of the original line. Posting: stock OUT at the original
 * purchase cost + journal Dr supplier/cash, Cr inventory/purchases/input-tax.
 */
@Injectable()
export class PurchaseReturnsService {
  constructor(
    private readonly support: DocumentSupportService,
    private readonly posting: PostingService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
    private readonly goodsNotes: GoodsNotesService,
    private readonly costCenters: CostCentersService,
  ) {}

  /**
   * Posted returns dated in the range (both ends inclusive), added up by
   * day, month, supplier, item or (tax category, rate) — the Phase 8 sales /
   * purchases / tax summaries and the dashboard. Header totals for day,
   * month and party; line amounts for item and tax (a header's totals are
   * the sums of its lines).
   */
  async summary(range: SummaryRange, groupBy: SummaryGroupBy): Promise<DocumentSummaryRow[]> {
    const { db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    // A return belongs to its original invoice's branch (ADR-003 §12). `where` also
    // filters the line groupBys through `purchaseReturn: where`, if any.
    const where = {
      companyId,
      status: 'POSTED' as const,
      returnDate: { gte: range.from, lte: range.to },
      AND: [{ originalInvoice: branchWhere() }],
    };
    if (groupBy === 'day' || groupBy === 'month') {
      const groups = await db.purchaseReturn.groupBy({
        by: ['returnDate'],
        where,
        _sum: { netTotal: true, taxTotal: true, grandTotal: true },
        _count: { _all: true },
      });
      const days = groups.map((g) =>
        summaryRow(dayKey(g.returnDate), g._count._all, {
          net: g._sum.netTotal,
          tax: g._sum.taxTotal,
          grand: g._sum.grandTotal,
        }),
      );
      return groupBy === 'month' ? foldMonths(days) : days;
    }
    if (groupBy === 'party') {
      const groups = await db.purchaseReturn.groupBy({
        by: ['supplierId'],
        where,
        _sum: { netTotal: true, taxTotal: true, grandTotal: true },
        _count: { _all: true },
      });
      const refs = await partyRefs(db, groups.map((g) => g.supplierId));
      return groups.map((g) =>
        summaryRow(
          g.supplierId.toString(),
          g._count._all,
          { net: g._sum.netTotal, tax: g._sum.taxTotal, grand: g._sum.grandTotal },
          { ref: refs.get(g.supplierId.toString()) ?? null },
        ),
      );
    }
    const lines = { purchaseReturn: where };
    if (groupBy === 'item') {
      const groups = await db.purchaseReturnLine.groupBy({
        by: ['itemId'],
        where: lines,
        _sum: { qtyBase: true, netAmount: true, taxAmount: true, lineTotal: true },
        _count: { _all: true },
      });
      const refs = await itemRefs(db, groups.map((g) => g.itemId));
      return groups.map((g) =>
        summaryRow(
          g.itemId.toString(),
          g._count._all,
          { qty: g._sum.qtyBase, net: g._sum.netAmount, tax: g._sum.taxAmount, grand: g._sum.lineTotal },
          { ref: refs.get(g.itemId.toString()) ?? null },
        ),
      );
    }
    const groups = await db.purchaseReturnLine.groupBy({
      by: ['taxCategoryId', 'taxRate'],
      where: lines,
      _sum: { qtyBase: true, netAmount: true, taxAmount: true, lineTotal: true },
      _count: { _all: true },
    });
    return taxRows(
      db,
      groups.map((g) => ({
        taxCategoryId: g.taxCategoryId,
        taxRate: g.taxRate,
        count: g._count._all,
        sums: { qty: g._sum.qtyBase, net: g._sum.netAmount, tax: g._sum.taxAmount, grand: g._sum.lineTotal },
      })),
    );
  }

  async taxTreatmentSummary(range: SummaryRange) {
    const { db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    const groups = await db.purchaseReturn.groupBy({
      by: ['supplierTaxTreatment'],
      where: {
        companyId,
        status: 'POSTED',
        returnDate: { gte: range.from, lte: range.to },
        AND: [{ originalInvoice: branchWhere() }],
      },
      _sum: { netTotal: true },
    });
    return groups.map((group) => ({
      treatment: group.supplierTaxTreatment,
      base: new Decimal(group._sum.netTotal?.toString() ?? '0'),
    }));
  }

  /**
   * Numbered page of returns (ADR-022), newest first unless `sort` says otherwise.
   * `q` matches the return number, the original invoice number and the supplier's
   * code and names. The caller's branches are those of the original invoice (ADR-003 §10).
   */
  async list(query: ListPurchaseReturnsQueryDto) {
    const { db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    if (query.from && query.to && query.from > query.to) {
      throw new DomainError(ErrorCode.INVALID_DATE_RANGE, 'from must not be after to', { from: query.from, to: query.to });
    }
    const q = query.q;
    const where: Prisma.PurchaseReturnWhereInput = {
      companyId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.supplierId ? { supplierId: BigInt(query.supplierId) } : {}),
      ...(query.from || query.to
        ? {
            returnDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      AND: [
        { originalInvoice: branchWhere() },
        q
          ? {
              OR: [
                { returnNo: { contains: q } },
                { originalInvoice: { invoiceNo: { contains: q } } },
                { supplier: { code: { contains: q } } },
                { supplier: { nameAr: { contains: q } } },
                { supplier: { nameEn: { contains: q } } },
              ],
            }
          : {},
      ],
    };
    const orderBy = orderByOf<'returnDate' | 'returnNo' | 'grandTotal', Prisma.PurchaseReturnOrderByWithRelationInput>(
      query.sort,
      '-returnDate',
      {
        returnDate: (dir) => ({ returnDate: dir }),
        returnNo: (dir) => ({ returnNo: dir }),
        grandTotal: (dir) => ({ grandTotal: dir }),
      },
      (dir) => ({ id: dir }),
    );
    return findPage(db, pageWindow(query), {
      rows: async (tx, window) =>
        withLineCounts(
          await tx.purchaseReturn.findMany({
            where,
            include: {
              supplier: { select: { id: true, code: true, nameAr: true, nameEn: true } },
              originalInvoice: { select: { id: true, invoiceNo: true } },
            },
            orderBy,
            ...window,
          }),
          'returnId',
          // Line counts of this page only (see withLineCounts).
          (ids) => tx.purchaseReturnLine.groupBy({ by: ['returnId'], where: { returnId: { in: ids } }, _count: { _all: true } }),
        ),
      count: (tx) => tx.purchaseReturn.count({ where }),
    });
  }

  /** One return; a return of another branch's invoice answers 404 (ADR-003 §11). */
  async get(id: bigint) {
    const { db } = this.support.tenant();
    const ret = await db.purchaseReturn.findFirst({
      where: { id, AND: [{ originalInvoice: branchWhere() }] },
      include: {
        supplier: true,
        originalInvoice: { select: { id: true, invoiceNo: true, invoiceDate: true } },
        warehouse: { select: { id: true, code: true, nameAr: true } },
        cashAccount: { select: { id: true, code: true, nameAr: true } },
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            item: { select: { id: true, code: true, nameAr: true } },
            originalLine: { select: { id: true, lineNo: true, qty: true, qtyBase: true } },
          },
        },
        journalEntry: { select: { id: true, entryNo: true, status: true } },
      },
    });
    if (!ret) throw DomainError.notFound('PurchaseReturn', id.toString());
    return ret;
  }

  private async assertCashRefundAccount(companyId: bigint, dto: CreatePurchaseReturnDto): Promise<void> {
    if (dto.refundType === 'CASH' && !dto.cashAccountId) {
      throw new DomainError(ErrorCode.VALIDATION, 'cashAccountId is required for cash refunds');
    }
    if (!dto.cashAccountId) return;
    const { db } = this.support.tenant();
    const account = await db.account.findFirst({
      where: {
        companyId,
        id: BigInt(dto.cashAccountId),
        isActive: true,
        isPostable: true,
        controlType: { in: ['CASH', 'BANK'] },
      },
      select: { id: true },
    });
    if (!account) throw new DomainError(ErrorCode.VALIDATION, 'cashAccountId must be an active cash/bank account');
  }

  private async prepareReturn(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    invoiceId: bigint,
    dto: CreatePurchaseReturnDto,
    excludingReturnId?: bigint,
  ) {
    const invoice = await tx.purchaseInvoice.findFirst({
      where: { id: invoiceId, companyId },
      include: { lines: true },
    });
    if (!invoice) throw DomainError.notFound('PurchaseInvoice', invoiceId.toString());
    if (invoice.status !== 'POSTED') throw new DomainError(ErrorCode.VALIDATION, 'Returns require a posted invoice');
    assertBranchAllowed(invoice.branchId);
    if (dto.costCenterId) await this.costCenters.assertUsable(tx, tenantId, companyId, BigInt(dto.costCenterId));
    const warehouseId = await returnWarehouse(tx, companyId, invoice.warehouseId, dto.warehouseId);
    assertRefundType(invoice.paymentType, dto.refundType);
    if (warehouseId !== null) {
      const consignmentSupplierId = await this.ledger.consignmentSupplierOf(tx, companyId, warehouseId);
      if (consignmentSupplierId !== null && !invoice.consignmentSettlement) {
        throw new DomainError(ErrorCode.CONSIGNMENT_WAREHOUSE_NOT_ALLOWED, 'Direct purchase returns cannot use a temporary warehouse');
      }
    }
    const prior = await tx.purchaseReturnLine.findMany({
      where: {
        tenantId,
        originalLine: { invoiceId: invoice.id },
        ...(excludingReturnId !== undefined ? { returnId: { not: excludingReturnId } } : {}),
      },
      select: { originalLineId: true, qtyBase: true, discountAmount: true, netAmount: true, taxAmount: true },
    });
    const resolved = computeReturnLines(invoice.lines, dto.lines, returnedByLine(prior));
    if (warehouseId === null) {
      assertNoStockWithoutWarehouse(warehouseId, await this.ledger.stockItemIds(tx, companyId, resolved.map((line) => line.orig.itemId)));
    }
    const totals = {
      netTotal: sum(resolved.map((line) => line.netAmount)),
      taxTotal: sum(resolved.map((line) => line.taxAmount)),
      grandTotal: sum(resolved.map((line) => line.lineTotal)),
    };
    return { invoice, warehouseId, resolved, totals };
  }

  async create(dto: CreatePurchaseReturnDto) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.assertCashRefundAccount(companyId, dto);

    const { ret, invoiceId } = await db.$transaction(async (tx) => {
      // TRADE-01: lock the original invoice first. Every return of it is
      // created and posted under this lock, so the returned-so-far read below
      // (this transaction's first plain read) sees all of them.
      await tx.$queryRaw`SELECT id FROM purchase_invoices WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${BigInt(dto.originalInvoiceId)} FOR UPDATE`;
      const prepared = await this.prepareReturn(tx, tenantId, companyId, BigInt(dto.originalInvoiceId), dto);
      const { invoice, warehouseId, resolved, totals } = prepared;
      const created = await tx.purchaseReturn.create({
        data: {
          tenantId,
          companyId,
          returnDate: new Date(dto.returnDate),
          originalInvoiceId: invoice.id,
          supplierId: invoice.supplierId,
          supplierTaxTreatment: invoice.supplierTaxTreatment,
          warehouseId,
          refundType: dto.refundType,
          cashAccountId: dto.cashAccountId ? BigInt(dto.cashAccountId) : null,
          costCenterId: dto.costCenterId ? BigInt(dto.costCenterId) : null,
          reason: dto.reason ?? null,
          ...totals,
          createdBy: this.support.userId() ?? null,
        },
      });
      await tx.purchaseReturnLine.createMany({
        data: resolved.map((r, i) => ({
          tenantId,
          returnId: created.id,
          lineNo: i + 1,
          originalLineId: r.orig.id,
          itemId: r.orig.itemId,
          qty: r.qty,
          qtyBase: r.qtyBase,
          unitCost: r.orig.unitCost,
          discountPct: r.orig.discountPct,
          discountAmount: r.discountAmount,
          netAmount: r.netAmount,
          taxCategoryId: r.orig.taxCategoryId,
          taxRate: r.orig.taxRate,
          taxAmount: r.taxAmount,
          lineTotal: r.lineTotal,
        })),
      });
      return { ret: created, invoiceId: invoice.id };
    }, POSTING_TX_OPTIONS);
    await this.audit.log({
      action: 'purchase_return.create',
      entityType: 'purchase_return',
      entityId: ret.id,
      after: { originalInvoiceId: invoiceId },
    });
    return this.get(ret.id);
  }

  async update(id: bigint, dto: CreatePurchaseReturnDto) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    const head = await db.purchaseReturn.findFirst({
      where: { id },
      select: { status: true, originalInvoiceId: true, originalInvoice: { select: { branchId: true } } },
    });
    if (!head) throw DomainError.notFound('PurchaseReturn', id.toString());
    assertBranchAllowed(head.originalInvoice.branchId);
    if (head.status !== 'DRAFT') throw new DomainError(ErrorCode.CONFLICT, 'Only draft purchase returns can be modified');
    if (BigInt(dto.originalInvoiceId) !== head.originalInvoiceId) {
      throw new DomainError(ErrorCode.VALIDATION, "A return's original invoice is set when it is created and never changes");
    }
    await this.assertCashRefundAccount(companyId, dto);
    await this.support.withRetry(() => db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM purchase_invoices WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${head.originalInvoiceId} FOR UPDATE`;
      const [locked] = await tx.$queryRaw<{ id: bigint; status: string }[]>`
        SELECT id, status FROM purchase_returns
        WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id} FOR UPDATE`;
      if (!locked) throw DomainError.notFound('PurchaseReturn', id.toString());
      if (locked.status !== 'DRAFT') throw new DomainError(ErrorCode.CONFLICT, 'Only draft purchase returns can be modified');
      const prepared = await this.prepareReturn(tx, tenantId, companyId, head.originalInvoiceId, dto, id);
      const { warehouseId, resolved, totals } = prepared;
      const before = await tx.purchaseReturn.findFirst({ where: { id }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
      if (!before) throw DomainError.notFound('PurchaseReturn', id.toString());
      await tx.purchaseReturn.update({
        where: { id },
        data: {
          returnDate: new Date(dto.returnDate), warehouseId, refundType: dto.refundType,
          cashAccountId: dto.cashAccountId ? BigInt(dto.cashAccountId) : null,
          costCenterId: dto.costCenterId ? BigInt(dto.costCenterId) : null,
          reason: dto.reason ?? null, ...totals, updatedBy: this.support.userId() ?? null,
        },
      });
      await tx.purchaseReturnLine.deleteMany({ where: { tenantId, returnId: id } });
      await tx.purchaseReturnLine.createMany({
        data: resolved.map((line, index) => ({
          tenantId, returnId: id, lineNo: index + 1, originalLineId: line.orig.id, itemId: line.orig.itemId,
          qty: line.qty, qtyBase: line.qtyBase, unitCost: line.orig.unitCost, discountPct: line.orig.discountPct,
          discountAmount: line.discountAmount, netAmount: line.netAmount, taxCategoryId: line.orig.taxCategoryId,
          taxRate: line.orig.taxRate, taxAmount: line.taxAmount, lineTotal: line.lineTotal,
        })),
      });
      await this.audit.log({
        action: 'purchase_return.update_draft', entityType: 'purchase_return', entityId: id,
        before: {
          returnDate: before.returnDate.toISOString().slice(0, 10),
          originalInvoiceId: before.originalInvoiceId.toString(),
          warehouseId: before.warehouseId?.toString() ?? null,
          cashAccountId: before.cashAccountId?.toString() ?? null,
          costCenterId: before.costCenterId?.toString() ?? null,
          reason: before.reason,
          lines: before.lines.map((line) => ({
            itemId: line.itemId.toString(),
            originalLineId: line.originalLineId.toString(),
            qty: line.qty.toString(),
            qtyBase: line.qtyBase.toString(),
            unitCost: line.unitCost.toString(),
          })),
        },
        after: { returnDate: dto.returnDate, reason: dto.reason ?? null, lines: dto.lines, ...totals },
      }, tx);
    }, POSTING_TX_OPTIONS));
    return this.get(id);
  }

  async deleteDraft(id: bigint) {
    const { db } = this.support.tenant();
    const ret = await db.purchaseReturn.findFirst({ where: { id } });
    if (!ret) throw DomainError.notFound('PurchaseReturn', id.toString());
    if (ret.status !== 'DRAFT') {
      throw new DomainError(ErrorCode.CONFLICT, 'Only draft returns can be deleted');
    }
    const original = await db.purchaseInvoice.findFirst({
      where: { id: ret.originalInvoiceId },
      select: { branchId: true },
    });
    assertBranchAllowed(original?.branchId);
    await db.purchaseReturn.delete({ where: { id } });
    return { deleted: true };
  }

  async post(id: bigint) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    const userId = this.support.userId();
    // The original invoice never changes on a return: read it first to lock it first.
    const head = await db.purchaseReturn.findFirst({ where: { id }, select: { originalInvoiceId: true } });
    if (!head) throw DomainError.notFound('PurchaseReturn', id.toString());

    const result = await this.support.withRetry(() =>
      db.$transaction(async (tx) => {
        // Lock the original invoice, then the return (§10.1 step 7), the order
        // every return path and voucher allocation follows. Every return of
        // the invoice is created and posted under the invoice lock (TRADE-01),
        // and as locking reads ahead of any plain read they make the reads
        // below see the latest committed state.
        await tx.$queryRaw`SELECT id FROM purchase_invoices WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${head.originalInvoiceId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM purchase_returns WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id} FOR UPDATE`;
        const draft = await tx.purchaseReturn.findFirst({
          where: { id },
          include: {
            lines: {
              orderBy: { lineNo: 'asc' },
              include: {
                originalLine: {
                  select: {
                    netAmount: true,
                    qtyBase: true,
                    consignmentSaleId: true,
                  },
                },
              },
            },
          },
        });
        if (!draft) throw DomainError.notFound('PurchaseReturn', id.toString());
        await assertWarehouseBranchAllowed(tx, draft.warehouseId);
        if (draft.status !== 'DRAFT') {
          throw new DomainError(ErrorCode.CONFLICT, 'Return is not a draft');
        }
        // A return belongs to its original invoice's branch (ADR-003).
        const original = await tx.purchaseInvoice.findFirst({
          where: { id: draft.originalInvoiceId },
          select: {
            branchId: true,
            paymentType: true,
            receivedGrnId: true,
            purchaseOrderId: true,
            consignmentSettlement: true,
            warehouseId: true,
            journalEntryId: true,
            lines: {
              select: {
                id: true,
                lineNo: true,
                qtyBase: true,
                netAmount: true,
                consignmentSaleId: true,
              },
            },
          },
        });
        const consignmentSupplierId =
          draft.warehouseId === null
            ? null
            : await this.ledger.consignmentSupplierOf(tx, companyId, draft.warehouseId);
        if (consignmentSupplierId !== null && !original?.consignmentSettlement) {
          throw new DomainError(
            ErrorCode.CONSIGNMENT_WAREHOUSE_NOT_ALLOWED,
            'Direct purchase returns cannot use a temporary warehouse',
          );
        }
        assertBranchAllowed(original?.branchId);
        // Again at posting: a draft saved before the rule may name another warehouse.
        if (original) assertReturnWarehouse(original.warehouseId, draft.warehouseId);
        if (original) assertRefundType(original.paymentType, draft.refundType);
        // TRADE-01: posted returns of the invoice plus this one stay within each line.
        const posted = await tx.purchaseReturnLine.findMany({
          where: { tenantId, purchaseReturn: { originalInvoiceId: draft.originalInvoiceId, status: 'POSTED' } },
          select: { originalLineId: true, qtyBase: true, discountAmount: true, netAmount: true, taxAmount: true },
        });
        const postedByLine = returnedByLine(posted);
        for (const line of draft.lines) {
          const orig = original?.lines.find((l) => l.id === line.originalLineId);
          const taken = postedByLine.get(line.originalLineId)?.qtyBase ?? new Decimal(0);
          if (!orig || taken.plus(line.qtyBase.toString()).gt(orig.qtyBase.toString())) {
            throw new DomainError(
              ErrorCode.VALIDATION,
              `Return qty exceeds remaining qty for line ${orig?.lineNo ?? line.lineNo}`,
            );
          }
        }
        if (draft.lines.length === 0) {
          throw new DomainError(ErrorCode.VALIDATION, 'Return has no lines');
        }
        if (draft.refundType === 'CASH' && !draft.cashAccountId) {
          throw new DomainError(ErrorCode.VALIDATION, 'cashAccountId is required for cash refunds');
        }

        const returnDate = new Date(draft.returnDate);
        const period = await this.posting.resolveOpenPeriod(tx, tenantId, companyId, returnDate);

        // Lock every (item, warehouse) in the fixed order before any movement.
        // Without a warehouse (a service-only invoice's return) nothing moves:
        // classify only, and refuse a stocked item.
        const warehouseId = draft.warehouseId;
        const isConsignmentSettlement = original?.consignmentSettlement === true;
        const stockItems =
          isConsignmentSettlement || warehouseId === null
            ? await this.ledger.stockItemIds(tx, companyId, draft.lines.map((l) => l.itemId))
            : await this.ledger.lockForDocument(
                tx,
                companyId,
                draft.lines.map((l) => ({ itemId: l.itemId, warehouseId })),
              );
        assertNoStockWithoutWarehouse(warehouseId, stockItems);
        let salesNetReturn = new Decimal(0);
        let shortageNetReturn = new Decimal(0);
        if (isConsignmentSettlement) {
          if (warehouseId === null) {
            throw new DomainError(ErrorCode.VALIDATION, 'A temporary-receipt settlement return requires its warehouse');
          }
          const supplierId = await this.ledger.consignmentSupplierOf(tx, companyId, warehouseId);
          if (supplierId === null || supplierId !== draft.supplierId) {
            throw new DomainError(ErrorCode.VALIDATION, 'The return supplier must match the temporary warehouse supplier');
          }
          const saleIds = draft.lines.map((line) => line.originalLine.consignmentSaleId);
          if (saleIds.some((saleId) => saleId === null)) {
            throw new DomainError(ErrorCode.VALIDATION, 'Settlement invoice lines must reference a temporary-receipt sale');
          }
          const uniqueSaleIds = [...new Set(saleIds as bigint[])];
          const sales = await tx.$queryRaw<{
            id: bigint;
            supplier_id: bigint;
            warehouse_id: bigint;
            item_id: bigint;
            source_type: 'SALES_INVOICE' | 'STOCK_COUNT';
            invoiced_qty: Prisma.Decimal;
          }[]>`
            SELECT id, supplier_id, warehouse_id, item_id, source_type, invoiced_qty
              FROM consignment_sales
             WHERE tenant_id = ${tenantId} AND company_id = ${companyId}
             AND id IN (${Prisma.join(uniqueSaleIds)})
             ORDER BY id FOR UPDATE`;
          const saleById = new Map(
            sales.map((sale) => [
              sale.id,
              {
                id: sale.id,
                supplierId: sale.supplier_id,
                warehouseId: sale.warehouse_id,
                itemId: sale.item_id,
                sourceType: sale.source_type,
                invoicedQty: sale.invoiced_qty,
              },
            ]),
          );
          for (const line of draft.lines) {
            const originalLine = line.originalLine;
            const saleId = originalLine.consignmentSaleId;
            const sale = saleId === null ? undefined : saleById.get(saleId);
            if (
              !sale ||
              sale.supplierId !== draft.supplierId ||
              sale.warehouseId !== warehouseId ||
              sale.itemId !== line.itemId
            ) {
              throw new DomainError(ErrorCode.VALIDATION, 'Settlement return line does not match its temporary-receipt sale');
            }
            if (line.qtyBase.gt(sale.invoicedQty)) {
              throw new DomainError(ErrorCode.VALIDATION, 'Settlement return exceeds the invoiced temporary-receipt quantity');
            }
            await tx.consignmentSale.update({
              where: { id: sale.id },
              data: { invoicedQty: { decrement: line.qtyBase } },
            });
            if (sale.sourceType === 'SALES_INVOICE') {
              salesNetReturn = salesNetReturn.plus(line.netAmount.toString());
            } else {
              shortageNetReturn = shortageNetReturn.plus(line.netAmount.toString());
            }
          }
        }

        // An invoice that billed a GRN received no stock itself: its goods
        // entered at the GRN's cost and its price difference was booked to
        // INVENTORY_ADJUSTMENT (ADR-016 §2).
        const received = original?.receivedGrnId ? await this.goodsNotes.billingSource(tx, original.receivedGrnId) : null;
        // ADR-026 §7: an invoice on a purchase order cleared each line's GRN
        // line at its receipt value: the goods leave at that value, per line.
        const billedReceipts = original?.purchaseOrderId ? await this.receiptValueByLine(tx, draft.originalInvoiceId) : null;

        // Split stock vs service portions for the journal.
        let stockNet = new Decimal(0);
        let serviceNet = new Decimal(0);
        let writeOff = new Decimal(0);
        let variance = new Decimal(0);
        for (const line of draft.lines) {
          if (isConsignmentSettlement) continue;
          if (stockItems.has(line.itemId)) {
            // TRADE-03 (§9.5, ADR-016 §3): the goods leave at the cost they
            // entered at, the value the journal takes off INVENTORY, not at
            // today's average: the original purchase line's cost, or for a
            // billed GRN the received cost, the line's share of the price
            // difference going back out of INVENTORY_ADJUSTMENT.
            const qtyBase = new Decimal(line.qtyBase.toString());
            const receipt = billedReceipts?.get(line.originalLineId);
            const grnItem = billedReceipts ? undefined : received?.byItem.get(line.itemId);
            const cost = receipt
              ? this.receiptReturnCost(receipt, qtyBase, posted.filter((p) => p.originalLineId === line.originalLineId))
              : grnItem
                ? {
                    unitCost: grnItem.value.div(grnItem.qty),
                    totalCost: qtyBase.eq(grnItem.qty) ? grnItem.value : round3(grnItem.value.times(qtyBase).div(grnItem.qty)),
                  }
                : {
                    unitCost: new Decimal(line.originalLine.netAmount.toString()).div(line.originalLine.qtyBase.toString()),
                    totalCost: new Decimal(line.netAmount.toString()),
                  };
            const res = await this.ledger.applyMovement(tx, companyId, {
              // Not null: assertNoStockWithoutWarehouse refused stock without one.
              warehouseId: warehouseId!,
              itemId: line.itemId,
              movementDate: returnDate,
              type: 'OUT',
              qty: line.qtyBase.toString(),
              unitCost: cost.unitCost,
              totalCost: cost.totalCost,
              sourceType: SOURCE,
              sourceId: draft.id,
              sourceLineId: line.id,
              description: `Purchase return ${draft.id}`,
            });
            stockNet = stockNet.plus(res.totalCost);
            variance = variance.plus(new Decimal(line.netAmount.toString()).minus(res.totalCost));
            writeOff = writeOff.plus(res.writeOff);
          } else {
            serviceNet = serviceNet.plus(line.netAmount);
          }
        }

        let originalCogsAccountId: bigint | null = null;
        let originalShrinkageAccountId: bigint | null = null;
        if (isConsignmentSettlement && original?.journalEntryId) {
          const originalSaleIds = original.lines.flatMap((line) => line.consignmentSaleId === null ? [] : [line.consignmentSaleId]);
          const originalSales = await tx.consignmentSale.findMany({
            where: { id: { in: originalSaleIds } },
            select: { id: true, sourceType: true },
          });
          const sourceTypeById = new Map(originalSales.map((sale) => [sale.id, sale.sourceType]));
          const originalSalesNet = sum(original.lines.filter((line) => sourceTypeById.get(line.consignmentSaleId!) === 'SALES_INVOICE').map((line) => line.netAmount));
          const originalShortageNet = sum(original.lines.filter((line) => sourceTypeById.get(line.consignmentSaleId!) === 'STOCK_COUNT').map((line) => line.netAmount));
          const sourceJournalLines = await tx.journalLine.findMany({
            where: { journalEntryId: original.journalEntryId, lineNo: { in: [1, 2] } },
            orderBy: { lineNo: 'asc' },
            select: { accountId: true },
          });
          let sourceLineIndex = 0;
          if (originalSalesNet.gt(0)) originalCogsAccountId = sourceJournalLines[sourceLineIndex++]?.accountId ?? null;
          if (originalShortageNet.gt(0)) originalShrinkageAccountId = sourceJournalLines[sourceLineIndex]?.accountId ?? null;
          if ((originalSalesNet.gt(0) && originalCogsAccountId === null) ||
              (originalShortageNet.gt(0) && originalShrinkageAccountId === null)) {
            throw new DomainError(ErrorCode.INTERNAL, 'The original settlement expense accounts could not be found');
          }
        }

        const mapping = await this.support.mappingAccounts(tx, tenantId, companyId, [
          ...(isConsignmentSettlement
            ? (['INPUT_TAX', 'SUPPLIERS_CONTROL'] as const)
            : (['INVENTORY', 'INVENTORY_ADJUSTMENT', 'PURCHASES', 'INPUT_TAX', 'SUPPLIERS_CONTROL', 'COGS'] as const)),
        ]);

        const journalLines: JournalLineInput[] = [];
        const grand = draft.grandTotal;
        const tax = draft.taxTotal;

        if (draft.refundType === 'CASH') {
          journalLines.push({
            accountId: draft.cashAccountId!,
            debit: grand.toString(),
            description: lineDescription('journal.line.cashRefundFromSupplier'),
          });
        } else {
          journalLines.push({
            accountId: mapping.SUPPLIERS_CONTROL,
            debit: grand.toString(),
            partyType: 'SUPPLIER',
            partyId: draft.supplierId,
            description: lineDescription('journal.line.purchaseReturnCreditNote'),
          });
        }
        if (isConsignmentSettlement) {
          if (salesNetReturn.gt(0)) {
            journalLines.push({ accountId: originalCogsAccountId!, credit: salesNetReturn.toString() });
          }
          if (shortageNetReturn.gt(0)) {
            journalLines.push({ accountId: originalShrinkageAccountId!, credit: shortageNetReturn.toString() });
          }
          if (tax.gt(0)) {
            journalLines.push({ accountId: mapping.INPUT_TAX, credit: tax.toString() });
          }
        } else if (stockNet.gt(0)) {
          journalLines.push({ accountId: mapping.INVENTORY, credit: stockNet.toString() });
        }
        // Return of a billed GRN: the line's price difference reversed.
        if (!isConsignmentSettlement && variance.gt(0)) {
          journalLines.push({
            accountId: mapping.INVENTORY_ADJUSTMENT,
            credit: variance.toString(),
            description: lineDescription('journal.line.invoiceVsGoodsReceived'),
          });
        } else if (!isConsignmentSettlement && variance.lt(0)) {
          journalLines.push({
            accountId: mapping.INVENTORY_ADJUSTMENT,
            debit: variance.abs().toString(),
            description: lineDescription('journal.line.invoiceVsGoodsReceived'),
          });
        }
        if (!isConsignmentSettlement && serviceNet.gt(0)) {
          journalLines.push({ accountId: mapping.PURCHASES, credit: serviceNet.toString() });
        }
        if (!isConsignmentSettlement && tax.gt(0)) {
          journalLines.push({ accountId: mapping.INPUT_TAX, credit: tax.toString() });
        }
        if (!isConsignmentSettlement) {
          journalLines.push(
            ...stockWriteOffLines(writeOff, { inventory: mapping.INVENTORY, adjustment: mapping.INVENTORY_ADJUSTMENT }),
          );
        }

        const returnNo = await this.posting.allocateEntryNo(
          tx, tenantId, companyId, 'PURCHASE_RETURN', returnDate,
        );
        const entry = await this.posting.postEntry(tx, {
          tenantId,
          companyId,
          branchId: original?.branchId ?? null,
          entryDate: returnDate,
          fiscalPeriodId: period.id,
          sourceType: SOURCE,
          sourceId: draft.id,
          description: draft.reason ?? `Purchase return ${returnNo}`,
          descriptionKey: draft.reason == null ? 'journal.auto.purchaseReturn' : null,
          descriptionParams: draft.reason == null ? { number: returnNo } : undefined,
          lines: journalLines,
          postedBy: userId ?? null,
          // ADR-024 §1.2: onto every income-statement line (expenses, cost, adjustments).
          costCenterId: draft.costCenterId,
          // ADR-024 §1.3: the document has a centre field, so a flagged line needs one.
          requireCostCenters: true,
        });

        await tx.purchaseReturn.update({
          where: { id: draft.id },
          data: {
            status: 'POSTED',
            returnNo,
            journalEntryId: entry.id,
            postedAt: new Date(),
            postedBy: userId ?? null,
          },
        });
        await this.audit.log({
          action: 'purchase_return.post',
          entityType: 'purchase_return',
          entityId: draft.id,
          after: { returnNo },
        }, tx);
        return { id: draft.id, returnNo };
      }, POSTING_TX_OPTIONS),
    );

    return this.get(result.id);
  }

  /**
   * ADR-026 §7: per line of an invoice on a purchase order, the base
   * quantity it billed and the value it cleared from 2104 (its receipt
   * links). A posted invoice's links never change, so a plain read under
   * the invoice's lock.
   */
  private async receiptValueByLine(tx: Prisma.TransactionClient, invoiceId: bigint): Promise<Map<bigint, { qty: Decimal; value: Decimal }>> {
    const links = await tx.purchaseInvoiceReceipt.findMany({
      where: { invoiceLine: { invoiceId } },
      select: { invoiceLineId: true, qty: true, clearedValue: true },
    });
    const out = new Map<bigint, { qty: Decimal; value: Decimal }>();
    for (const l of links) {
      if (l.clearedValue === null) {
        throw new DomainError(ErrorCode.INTERNAL, `Receipt link of invoice line ${l.invoiceLineId} has no cleared value`);
      }
      const cur = out.get(l.invoiceLineId) ?? { qty: new Decimal(0), value: new Decimal(0) };
      out.set(l.invoiceLineId, { qty: cur.qty.plus(l.qty.toString()), value: cur.value.plus(l.clearedValue.toString()) });
    }
    return out;
  }

  /**
   * The cost a return of `qtyBase` from a line billed from receipts leaves
   * at (ADR-026 §7, ADR-016 §2): the receipt value pro rata, cumulatively
   * (clearedThrough), so each return lies between 0 and what is left and the
   * line's returns add up to its receipt value exactly, the last one taking
   * the rest. `prior`: the posted returns of the same line.
   */
  private receiptReturnCost(
    receipt: { qty: Decimal; value: Decimal },
    qtyBase: Decimal,
    prior: { qtyBase: { toString(): string } }[],
  ): { unitCost: Decimal; totalCost: Decimal } {
    const priorQty = sum(prior.map((p) => p.qtyBase.toString()));
    const totalCost = clearedThrough(receipt.value, priorQty.plus(qtyBase), receipt.qty).minus(
      clearedThrough(receipt.value, priorQty, receipt.qty),
    );
    return { unitCost: receipt.value.div(receipt.qty), totalCost };
  }
}
