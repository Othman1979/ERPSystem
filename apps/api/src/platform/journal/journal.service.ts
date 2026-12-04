import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContext } from '../../common/cls/cls.types.js';
import { Decimal } from '../../common/decimal/decimal.utils.js';
import { assertBranchAllowed, branchWhere, currentBranchId } from '../../common/branch/branch-context.js';
import { findPage } from '../../common/paging/find-page.js';
import { withLineCounts } from '../../common/paging/line-counts.js';
import { orderByOf, pageWindow } from '../../common/paging/page-query.dto.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PartiesService } from '../parties/parties.service.js';
import { POSTING_TX_OPTIONS } from '../../prisma/transaction-options.js';
import {
  CreateJournalVoucherKindDto,
  CreateJournalEntryDto,
  CreateOpeningEntryDto,
  type ListJournalEntriesQueryDto,
  ReverseJournalEntryDto,
  UpdateJournalVoucherKindDto,
  UnpostJournalEntryDto,
} from './dto/journal.dto.js';
import {
  PostingService,
  type JournalLineInput,
  type NormalizedLine,
} from './posting.service.js';
import { lineDescriptionKey } from './line-description.js';
import { PartyUsageRegistry } from '../parties/party-usage.registry.js';
import { CostCentersService } from '../cost-centers/cost-centers.service.js';
import { CostCenterUsageRegistry } from '../cost-centers/cost-center-usage.registry.js';
import { YearClosingDraftRegistry, yearClosingDraft, yearClosingDraftText } from '../accounting/year-closing-draft.registry.js';
import { currentCompanyFilter, currentCompanySqlFilter } from '../../common/cls/current-company.js';
import { DocumentLocksService } from '../document-locks/document-locks.service.js';
import { DOCUMENT_TYPE_PREFIXES } from '../accounting/chart-template.js';

const MANUAL_SOURCE = 'MANUAL_JOURNAL';
const OPENING_SOURCE = 'OPENING_ENTRY';
const SYSTEM_VOUCHER_KINDS = [
  { code: 'JOURNAL', nameAr: 'قيد يومية', nameEn: 'Journal' },
  { code: 'RECEIPT_VOUCHER', nameAr: 'سند قبض', nameEn: 'Receipt voucher' },
  { code: 'PAYMENT_VOUCHER', nameAr: 'سند صرف', nameEn: 'Payment voucher' },
] as const;
const RESERVED_VOUCHER_KIND_CODES = new Set([
  ...SYSTEM_VOUCHER_KINDS.map(({ code }) => code),
  'OPENING',
  'CLOSING',
]);
const RESERVED_DOCUMENT_PREFIXES = new Set(Object.values(DOCUMENT_TYPE_PREFIXES));

function isRetryable(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  const msg = String((err as Error)?.message ?? '');
  return code === 'P2034' || /deadlock|lock wait timeout/i.test(msg);
}

/**
 * Manual journal lifecycle: DRAFT → POSTED, plus reversal and the guided
 * opening-balance entry (docs/BUILD_PLAN.md §8.2, §8.3, §8.6).
 */
@Injectable()
export class JournalService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
    private readonly parties: PartiesService,
    private readonly partyUsage: PartyUsageRegistry,
    private readonly costCenters: CostCentersService,
    private readonly costCenterUsage: CostCenterUsageRegistry,
    private readonly yearClosingDrafts: YearClosingDraftRegistry,
    private readonly documentLocks: DocumentLocksService,
  ) {}

  onModuleInit(): void {
    this.documentLocks.registerTarget('JOURNAL_ENTRY', {
      lockForEdit: async (tx, docId) => {
        const { tenantId } = this.tenant();
        const [row] = await tx.$queryRaw<{ branch_id: bigint | null }[]>`
          SELECT branch_id FROM journal_entries
           WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${docId}
           FOR UPDATE`;
        if (!row) throw DomainError.notFound('JOURNAL_ENTRY', docId.toString());
        return { branchId: row.branch_id };
      },
      find: async (db, docId) => {
        const { tenantId } = this.tenant();
        const [row] = await db.$queryRaw<{ branch_id: bigint | null }[]>`
          SELECT branch_id FROM journal_entries
           WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${docId}`;
        if (!row) throw DomainError.notFound('JOURNAL_ENTRY', docId.toString());
        return { branchId: row.branch_id };
      },
    });
    this.partyUsage.register('journal', (tx, partyId) => this.partyInUse(tx, partyId));
    this.costCenterUsage.register('journal', (tx, id) => this.costCenterInUse(tx, id));
    this.yearClosingDrafts.register('JOURNAL_ENTRY', async (tx, tenantId, companyId, from, to) => {
      const rows = await tx.journalEntry.findMany({
        where: { tenantId, companyId, status: 'DRAFT', entryDate: { gte: from, lte: to } },
        select: { id: true, entryDate: true, entryNo: true, description: true },
      });
      return rows.map((row) => yearClosingDraft(
        'JOURNAL_ENTRY',
        row.id,
        row.entryDate,
        row.entryNo,
        yearClosingDraftText(row.description),
      ));
    });
  }

  async listVoucherKinds() {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const [customKinds, customCounts, systemCounts] = await Promise.all([
      db.journalVoucherKind.findMany({
        where: { tenantId, companyId },
        orderBy: { code: 'asc' },
      }),
      db.journalEntry.groupBy({
        by: ['voucherKindId'],
        where: { tenantId, companyId, voucherKindId: { not: null }, AND: [branchWhere()] },
        _count: { _all: true },
      }),
      db.journalEntry.groupBy({
        by: ['voucherType'],
        where: { tenantId, companyId, voucherKindId: null, AND: [branchWhere()] },
        _count: { _all: true },
      }),
    ]);
    const countByKind = new Map(
      customCounts.map((row) => [row.voucherKindId!.toString(), row._count._all]),
    );
    const countByType = new Map(systemCounts.map((row) => [row.voucherType, row._count._all]));
    return [
      ...SYSTEM_VOUCHER_KINDS.map((kind) => ({
        id: null,
        ...kind,
        prefix: null,
        startNumber: null,
        padding: null,
        isActive: true,
        isSystem: true,
        usedCount: countByType.get(kind.code) ?? 0,
      })),
      ...customKinds.map((kind) => ({
        id: kind.id,
        code: kind.code,
        nameAr: kind.nameAr,
        nameEn: kind.nameEn,
        prefix: kind.prefix,
        startNumber: kind.startNumber,
        padding: kind.padding,
        isActive: kind.isActive,
        isSystem: false,
        usedCount: countByKind.get(kind.id.toString()) ?? 0,
      })),
    ];
  }

  async createVoucherKind(dto: CreateJournalVoucherKindDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    if (RESERVED_VOUCHER_KIND_CODES.has(dto.code)) {
      throw new DomainError(ErrorCode.CONFLICT, 'Voucher kind code is reserved', { field: 'code' });
    }
    try {
      return await db.$transaction(async (tx) => {
        await this.assertVoucherKindPrefixAvailable(tx, tenantId, companyId, dto.prefix);
        const kind = await tx.journalVoucherKind.create({
          data: {
            tenantId,
            companyId,
            code: dto.code,
            nameAr: dto.nameAr,
            nameEn: dto.nameEn ?? null,
            prefix: dto.prefix,
            startNumber: dto.startNumber,
            padding: dto.padding,
            createdBy: this.userId() ?? null,
          },
        });
        await this.audit.log({
          action: 'journal_voucher_kind.create',
          entityType: 'journal_voucher_kind',
          entityId: kind.id,
          after: {
            code: kind.code,
            nameAr: kind.nameAr,
            nameEn: kind.nameEn,
            prefix: kind.prefix,
            startNumber: kind.startNumber,
            padding: kind.padding,
            isActive: kind.isActive,
          },
        }, tx);
        return {
          id: kind.id,
          code: kind.code,
          nameAr: kind.nameAr,
          nameEn: kind.nameEn,
          prefix: kind.prefix,
          startNumber: kind.startNumber,
          padding: kind.padding,
          isActive: kind.isActive,
          isSystem: false,
          usedCount: 0,
        };
      }, POSTING_TX_OPTIONS);
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        const duplicatePrefix = await db.journalVoucherKind.findFirst({
          where: { tenantId, companyId, prefix: dto.prefix, code: { not: dto.code } },
          select: { id: true },
        });
        if (duplicatePrefix) {
          throw new DomainError(ErrorCode.CONFLICT, 'Voucher kind prefix is already used', { field: 'prefix' });
        }
        throw new DomainError(ErrorCode.DUPLICATE_CODE, 'Voucher kind code already exists', {
          field: 'code',
          code: dto.code,
        });
      }
      throw error;
    }
  }

  async updateVoucherKind(id: bigint, dto: UpdateJournalVoucherKindDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    try {
      const result = await db.$transaction(async (tx) => {
      const locked = (await tx.$queryRaw`
        SELECT id FROM journal_voucher_kinds
        WHERE tenant_id = ${tenantId} AND company_id = ${companyId} AND id = ${id}
        FOR UPDATE
      `) as { id: bigint }[];
      if (!locked[0]) throw DomainError.notFound('JournalVoucherKind', id.toString());
      const before = await tx.journalVoucherKind.findFirst({
        where: { tenantId, companyId, id },
      });
      if (!before) throw DomainError.notFound('JournalVoucherKind', id.toString());
      const usedCount = await tx.journalEntry.count({
        where: { tenantId, companyId, voucherKindId: id },
      });
      if (usedCount > 0 && dto.prefix !== undefined && dto.prefix !== before.prefix) {
        throw new DomainError(ErrorCode.CONFLICT, 'A used voucher kind prefix cannot be changed', {
          field: 'prefix',
        });
      }
      if (dto.prefix !== undefined && dto.prefix !== before.prefix) {
        await this.assertVoucherKindPrefixAvailable(tx, tenantId, companyId, dto.prefix, id);
      }
      if (usedCount > 0 && dto.startNumber !== undefined && dto.startNumber !== before.startNumber) {
        throw new DomainError(ErrorCode.CONFLICT, 'A used voucher kind start number cannot be changed', {
          field: 'startNumber',
        });
      }
      if (usedCount > 0 && dto.padding !== undefined && dto.padding !== before.padding) {
        throw new DomainError(ErrorCode.CONFLICT, 'A used voucher kind padding cannot be changed', {
          field: 'padding',
        });
      }
      const updated = await tx.journalVoucherKind.update({
        where: { id },
        data: {
          nameAr: dto.nameAr,
          nameEn: dto.nameEn === undefined ? before.nameEn : dto.nameEn,
          isActive: dto.isActive,
          prefix: dto.prefix ?? before.prefix,
          startNumber: dto.startNumber ?? before.startNumber,
          padding: dto.padding ?? before.padding,
        },
      });
      await this.audit.log({
        action: 'journal_voucher_kind.update',
        entityType: 'journal_voucher_kind',
        entityId: id,
        before: {
          nameAr: before.nameAr,
          nameEn: before.nameEn,
          prefix: before.prefix,
          startNumber: before.startNumber,
          padding: before.padding,
          isActive: before.isActive,
        },
        after: {
          nameAr: updated.nameAr,
          nameEn: updated.nameEn,
          prefix: updated.prefix,
          startNumber: updated.startNumber,
          padding: updated.padding,
          isActive: updated.isActive,
        },
      }, tx);
      return { updated, usedCount };
      }, POSTING_TX_OPTIONS);
      return {
        id: result.updated.id,
        code: result.updated.code,
        nameAr: result.updated.nameAr,
        nameEn: result.updated.nameEn,
        prefix: result.updated.prefix,
        startNumber: result.updated.startNumber,
        padding: result.updated.padding,
        isActive: result.updated.isActive,
        isSystem: false,
        usedCount: result.usedCount,
      };
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Voucher kind prefix is already used', { field: 'prefix' });
      }
      throw error;
    }
  }

  /**
   * ADR-024 §1.7: journal lines that reference the cost centre, drafts included.
   * journal_lines.cost_center_id has no FK: this check is the only guard.
   */
  async costCenterInUse(tx: Prisma.TransactionClient, costCenterId: bigint): Promise<string | null> {
    const line = await tx.journalLine.findFirst({ where: { costCenterId }, select: { id: true } });
    return line ? 'journal_lines' : null;
  }

  /**
   * Cost centres typed on manual and opening lines must be the company's.
   * Shared-locked to COMMIT inside the transaction that inserts the lines
   * (journal_lines.cost_center_id has no FK), so a concurrent delete waits and
   * then sees the line. The active / leaf checks run at posting (validateLines).
   */
  private async assertCostCenters(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    lines: { costCenterId?: string | null }[],
  ): Promise<void> {
    const ids = lines.filter((l) => l.costCenterId).map((l) => BigInt(l.costCenterId!));
    if (ids.length === 0) return;
    const found = await this.costCenters.lockForPosting(tx, tenantId, companyId, ids);
    lines.forEach((l, i) => {
      if (l.costCenterId && !found.has(BigInt(l.costCenterId))) {
        throw new DomainError(ErrorCode.NOT_FOUND, `Line ${i + 1}: cost centre ${l.costCenterId} not found`, {
          line: i + 1,
          costCenterId: l.costCenterId,
        });
      }
    });
  }

  /**
   * DB-15 / ADR-021: the first journal table that references the party in
   * any status (drafts included), or null, read on the caller's transaction.
   * A party used here is deactivated, never deleted.
   */
  async partyInUse(tx: Prisma.TransactionClient, partyId: bigint): Promise<string | null> {
    // journal_lines.party_id has no FK to parties: this check is the only guard.
    const line = await tx.journalLine.findFirst({
      where: { partyType: { in: ['CUSTOMER', 'SUPPLIER'] }, partyId },
      select: { id: true },
    });
    return line ? 'journal_lines' : null;
  }

  /**
   * Party ids typed by the user (manual and opening entries) must be parties
   * of this company, of the line's kind (a BOTH party fits either). Document
   * entries take their party from the document, so they skip this.
   * Runs inside the transaction that inserts the lines: the parties are
   * shared-locked until COMMIT, so a concurrent delete can't orphan a line
   * (journal_lines.party_id has no FK; ADR-021).
   */
  private async assertParties(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    lines: { partyType?: 'CUSTOMER' | 'SUPPLIER' | null; partyId?: string | null }[],
  ): Promise<void> {
    const ids = [...new Set(lines.filter((l) => l.partyId).map((l) => BigInt(l.partyId!)))];
    if (ids.length === 0) return;
    const typeById = await this.parties.lockForReference(tx, companyId, ids);
    lines.forEach((l, i) => {
      if (!l.partyId) return;
      const type = typeById.get(BigInt(l.partyId));
      if (!type) {
        throw new DomainError(ErrorCode.NOT_FOUND, `Line ${i + 1}: party ${l.partyId} not found`, {
          line: i + 1,
          partyId: l.partyId,
        });
      }
      if (l.partyType && type !== 'BOTH' && type !== l.partyType) {
        throw new DomainError(
          ErrorCode.PARTY_TYPE_MISMATCH,
          `Line ${i + 1}: party ${l.partyId} is a ${type}, not a ${l.partyType}`,
          { line: i + 1, partyId: l.partyId },
        );
      }
    });
  }

  /**
   * LEDGER-09: an account id that is missing or belongs to another tenant or
   * company must be a 404 here, not a foreign-key failure (500) at insert time.
   */
  private async assertAccountsExist(
    db: ReturnType<PrismaService['forTenant']>,
    companyId: bigint,
    lines: { accountId: string }[],
  ): Promise<void> {
    const ids = [...new Set(lines.map((l) => BigInt(l.accountId)))];
    const found = new Set(
      (await db.account.findMany({
        where: { companyId, id: { in: ids } },
        select: { id: true },
      })).map((a) => a.id),
    );
    lines.forEach((l, i) => {
      if (!found.has(BigInt(l.accountId))) {
        throw new DomainError(ErrorCode.NOT_FOUND, `Line ${i + 1}: account ${l.accountId} not found`, {
          line: i + 1,
          accountId: l.accountId,
        });
      }
    });
  }

  private tenant() {
    const tenantId = ClsServiceManager.getClsService<RequestContext>().get('tenantId');
    if (!tenantId) throw new DomainError(ErrorCode.FORBIDDEN, 'No tenant selected');
    return { tenantId, db: this.prisma.forTenant(tenantId) };
  }

  private async companyId(db: ReturnType<PrismaService['forTenant']>): Promise<bigint> {
    const company = await db.company.findFirst({
      where: { isActive: true, ...currentCompanyFilter() },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (!company) throw new DomainError(ErrorCode.INTERNAL, 'Tenant has no active company');
    return company.id;
  }

  private userId(): bigint | undefined {
    return ClsServiceManager.getClsService<RequestContext>().get('userId');
  }

  private async assertActiveVoucherKind(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    id: bigint,
  ): Promise<void> {
    const kind = await tx.journalVoucherKind.findFirst({
      where: { tenantId, companyId, id, isActive: true },
      select: { id: true },
    });
    if (!kind) throw DomainError.notFound('JournalVoucherKind', id.toString());
  }

  private async assertVoucherKindPrefixAvailable(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    prefix: string,
    excludingId?: bigint,
  ): Promise<void> {
    if (RESERVED_DOCUMENT_PREFIXES.has(prefix)) {
      throw new DomainError(ErrorCode.CONFLICT, 'Voucher kind prefix is reserved', { field: 'prefix' });
    }
    const existing = await tx.journalVoucherKind.findFirst({
      where: {
        tenantId,
        companyId,
        prefix,
        ...(excludingId === undefined ? {} : { id: { not: excludingId } }),
      },
      select: { id: true },
    });
    if (existing) {
      throw new DomainError(ErrorCode.CONFLICT, 'Voucher kind prefix is already used', { field: 'prefix' });
    }
  }

  /**
   * One numbered page of journal entries (ADR-022, LEDGER-08): the caller's
   * branches only (ADR-003 §10), newest first unless `sort` says otherwise.
   */
  async list(query: ListJournalEntriesQueryDto) {
    const { db } = this.tenant();
    const companyId = await this.companyId(db);
    const allBranches = ClsServiceManager.getClsService<RequestContext>().get('branchScope') === 'ALL';
    if (query.from && query.to && query.from > query.to) {
      throw new DomainError(ErrorCode.INVALID_DATE_RANGE, 'from must not be after to', { from: query.from, to: query.to });
    }
    const q = query.q;
    const where: Prisma.JournalEntryWhereInput = {
      companyId,
      ...(allBranches ? {} : { isClosing: false }),
      ...(query.status ? { status: query.status } : {}),
      ...(query.voucherKindId
        ? { voucherKindId: BigInt(query.voucherKindId) }
        : query.voucherType
          ? { voucherType: query.voucherType, voucherKindId: null }
          : {}),
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
      ...(query.from || query.to
        ? {
            entryDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      AND: [
        branchWhere(),
        q ? { OR: [{ entryNo: { contains: q } }, { description: { contains: q } }] } : {},
      ],
    };
    const orderBy = orderByOf<'entryDate' | 'entryNo', Prisma.JournalEntryOrderByWithRelationInput>(
      query.sort,
      '-entryDate',
      { entryDate: (dir) => ({ entryDate: dir }), entryNo: (dir) => ({ entryNo: dir }) },
      (dir) => ({ id: dir }),
    );
    return findPage(db, pageWindow(query), {
      rows: async (tx, window) => {
        const entries = await tx.journalEntry.findMany({
          where,
          orderBy,
          // reversals: lets the list tag reversed entries.
          include: {
            voucherKind: { select: { id: true, code: true, nameAr: true, nameEn: true } },
            reversals: { select: { id: true, entryNo: true } },
          },
          ...window,
        });
        // Line counts of this page only (the `_count` include took ~3.4 s on 750k lines, Wave 4A).
        return withLineCounts(entries, 'journalEntryId', (ids) =>
          tx.journalLine.groupBy({ by: ['journalEntryId'], where: { journalEntryId: { in: ids } }, _count: { _all: true } }),
        );
      },
      count: (tx) => tx.journalEntry.count({ where }),
    });
  }

  async draftCount(): Promise<number> {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    return db.journalEntry.count({
      where: {
        tenantId,
        companyId,
        status: 'DRAFT',
        sourceType: { in: ['MANUAL_JOURNAL', 'OPENING_ENTRY'] },
        AND: [branchWhere()],
      },
    });
  }

  /** One entry; another branch's answers 404 like another tenant's (ADR-003 §11). */
  async get(id: bigint) {
    const { db } = this.tenant();
    const allBranches = ClsServiceManager.getClsService<RequestContext>().get('branchScope') === 'ALL';
    const entry = await db.journalEntry.findFirst({
      where: { id, ...branchWhere(), ...(allBranches ? {} : { isClosing: false }) },
      include: {
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            account: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          },
        },
        voucherKind: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        reversalOf: { select: { id: true, entryNo: true, entryDate: true } },
        reversals: { select: { id: true, entryNo: true, entryDate: true, status: true } },
      },
    });
    if (!entry) throw DomainError.notFound('JournalEntry', id.toString());
    return {
      ...entry,
      lines: entry.lines.map((line) => ({
        ...line,
        descriptionKey: lineDescriptionKey(line.description),
      })),
    };
  }

  /** Creates a DRAFT manual journal. Posting happens via /post. */
  async createDraft(dto: CreateJournalEntryDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const branchId = currentBranchId();
    const voucherKindId = dto.voucherKindId ? BigInt(dto.voucherKindId) : null;
    const voucherType = dto.voucherType ?? 'JOURNAL';
    if (voucherKindId !== null && voucherType !== 'JOURNAL') {
      throw new DomainError(ErrorCode.VALIDATION, 'A custom voucher kind requires voucherType JOURNAL', {
        field: 'voucherType',
      });
    }
    await this.assertAccountsExist(db, companyId, dto.lines);

    const entry = await db.$transaction(async (tx) => {
      if (voucherKindId !== null) {
        await this.assertActiveVoucherKind(tx, tenantId, companyId, voucherKindId);
      }
      await this.assertParties(tx, companyId, dto.lines);
      await this.assertCostCenters(tx, tenantId, companyId, dto.lines);
      const created = await tx.journalEntry.create({
        data: {
          tenantId,
          companyId,
          // Branch from the request context (BranchGuard), never the body — ADR-003.
          branchId,
          entryDate: new Date(dto.entryDate),
          sourceType: MANUAL_SOURCE,
          voucherType,
          voucherKindId,
          status: 'DRAFT',
          description: dto.description ?? null,
        },
      });
      // source_id = own id keeps the (source_type, source_id, kind) unique
      // slot occupied for this draft and its future reversal.
      await tx.journalEntry.update({
        where: { id: created.id },
        data: { sourceId: created.id },
      });
      await tx.journalLine.createMany({
        data: dto.lines.map((l, i) => ({
          tenantId,
          journalEntryId: created.id,
          lineNo: i + 1,
          accountId: BigInt(l.accountId),
          debit: l.debit ?? '0',
          credit: l.credit ?? '0',
          partyType: l.partyType ?? null,
          partyId: l.partyId ? BigInt(l.partyId) : null,
          description: l.description ?? null,
          branchId,
          costCenterId: l.costCenterId ? BigInt(l.costCenterId) : null,
          // LEDGER-19: lines follow the date of their draft entry.
          entryDate: created.entryDate,
        })),
      });
      return created;
    }, POSTING_TX_OPTIONS);

    await this.audit.log({
      action: 'journal.create_draft',
      entityType: 'journal_entry',
      entityId: entry.id,
      after: { entryDate: dto.entryDate, lines: dto.lines.length },
    });
    return this.get(entry.id);
  }

  /** Replaces the content of a locked DRAFT manual journal. */
  async updateDraft(id: bigint, dto: CreateJournalEntryDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    await this.assertAccountsExist(db, companyId, dto.lines);

    await this.withRetry(() =>
      db.$transaction(async (tx) => {
        const rows = (await tx.$queryRaw`
          SELECT id, status, source_type, branch_id, voucher_type, voucher_kind_id, entry_no
          FROM journal_entries
          WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id}
          FOR UPDATE
        `) as {
          id: bigint;
          status: string;
          source_type: string;
          branch_id: bigint | null;
          voucher_type: 'JOURNAL' | 'RECEIPT_VOUCHER' | 'PAYMENT_VOUCHER';
          voucher_kind_id: bigint | null;
          entry_no: string | null;
        }[];
        const entry = rows[0];
        if (!entry) throw DomainError.notFound('JournalEntry', id.toString());
        if (entry.status !== 'DRAFT') {
          throw new DomainError(ErrorCode.ENTRY_NOT_DRAFT, 'Only draft entries can be edited');
        }
        assertBranchAllowed(entry.branch_id);
        await this.documentLocks.requireHeld(tx, 'JOURNAL_ENTRY', id);
        if (entry.source_type !== MANUAL_SOURCE) {
          throw new DomainError(
            ErrorCode.REVERSE_VIA_DOCUMENT,
            `This entry was generated by ${entry.source_type}; edit that document instead`,
          );
        }
        const voucherKindId = dto.voucherKindId === undefined
          ? entry.voucher_kind_id
          : dto.voucherKindId === null
            ? null
            : BigInt(dto.voucherKindId);
        const voucherKindChanged = voucherKindId !== entry.voucher_kind_id;
        if (entry.entry_no !== null && voucherKindChanged) {
          throw new DomainError(ErrorCode.CONFLICT, 'A numbered draft voucher kind cannot be changed', {
            field: 'voucherKindId',
          });
        }
        if (voucherKindChanged && voucherKindId !== null) {
          await this.assertActiveVoucherKind(tx, tenantId, companyId, voucherKindId!);
        }
        const voucherType = dto.voucherType ?? entry.voucher_type;
        if (voucherKindId !== null && voucherType !== 'JOURNAL') {
          throw new DomainError(ErrorCode.VALIDATION, 'A custom voucher kind requires voucherType JOURNAL', {
            field: 'voucherType',
          });
        }
        await this.assertParties(tx, companyId, dto.lines);
        await this.assertCostCenters(tx, tenantId, companyId, dto.lines);

        const before = await tx.journalEntry.findFirst({
          where: { tenantId, id },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        });
        if (!before) throw DomainError.notFound('JournalEntry', id.toString());

        const entryDate = new Date(dto.entryDate);
        const updated = await tx.journalEntry.updateMany({
          where: { tenantId, id, status: 'DRAFT' },
          data: {
            entryDate,
            description: dto.description ?? null,
            voucherType,
            voucherKindId,
          },
        });
        if (updated.count !== 1) {
          throw new DomainError(ErrorCode.ENTRY_NOT_DRAFT, 'Only draft entries can be edited');
        }
        await tx.journalLine.deleteMany({ where: { tenantId, journalEntryId: id } });
        await tx.journalLine.createMany({
          data: dto.lines.map((line, index) => ({
            tenantId,
            journalEntryId: id,
            lineNo: index + 1,
            accountId: BigInt(line.accountId),
            debit: line.debit ?? '0',
            credit: line.credit ?? '0',
            partyType: line.partyType ?? null,
            partyId: line.partyId ? BigInt(line.partyId) : null,
            description: line.description ?? null,
            branchId: entry.branch_id,
            costCenterId: line.costCenterId ? BigInt(line.costCenterId) : null,
            // LEDGER-19: lines follow the updated date of their draft entry.
            entryDate,
          })),
        });
        await this.audit.log({
          action: 'journal.update_draft',
          entityType: 'journal_entry',
          entityId: id,
          before: {
            entryDate: before.entryDate.toISOString().slice(0, 10),
            description: before.description,
            voucherKindId: before.voucherKindId?.toString() ?? null,
            lines: before.lines.map((line) => ({
              accountId: line.accountId.toString(),
              debit: line.debit.toString(),
              credit: line.credit.toString(),
              partyType: line.partyType,
              partyId: line.partyId?.toString() ?? null,
              description: line.description,
              branchId: line.branchId?.toString() ?? null,
              costCenterId: line.costCenterId?.toString() ?? null,
            })),
          },
          after: {
            entryDate: dto.entryDate,
            description: dto.description ?? null,
            voucherKindId: voucherKindId?.toString() ?? null,
            lines: dto.lines,
          },
        }, tx);
      }, POSTING_TX_OPTIONS),
    );
    return this.get(id);
  }

  /** Deletes a DRAFT entry (and its lines via cascade). */
  async deleteDraft(id: bigint) {
    const { tenantId, db } = this.tenant();
    // LEDGER-01: a delete racing a post used to remove a posted entry. Lock the
    // row first and re-check the status inside the same transaction.
    await this.withRetry(() => db.$transaction(async (tx) => {
      const rows = (await tx.$queryRaw`
        SELECT id, status, source_type, branch_id, entry_no FROM journal_entries
        WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id}
        FOR UPDATE
      `) as {
        id: bigint;
        status: string;
        source_type: string;
        branch_id: bigint | null;
        entry_no: string | null;
      }[];
      const entry = rows[0];
      if (!entry) throw DomainError.notFound('JournalEntry', id.toString());
      if (entry.status !== 'DRAFT') {
        throw new DomainError(ErrorCode.ENTRY_NOT_DRAFT, 'Only draft entries can be deleted');
      }
      assertBranchAllowed(entry.branch_id);
      if (entry.source_type !== MANUAL_SOURCE) {
        throw new DomainError(
          ErrorCode.REVERSE_VIA_DOCUMENT,
          `This entry was generated by ${entry.source_type}; edit that document instead`,
        );
      }
      if (entry.entry_no !== null) {
        throw new DomainError(
          ErrorCode.UNPOSTED_ENTRY_NOT_DELETABLE,
          'An unposted numbered entry must be reposted or reversed after reposting',
        );
      }
      await this.documentLocks.assertNotLockedByOther(tx, 'JOURNAL_ENTRY', id);
      const { count } = await tx.journalEntry.deleteMany({
        where: { tenantId, id, status: 'DRAFT' },
      });
      if (count !== 1) {
        throw new DomainError(ErrorCode.ENTRY_NOT_DRAFT, 'Only draft entries can be deleted');
      }
    }, POSTING_TX_OPTIONS));
    await this.audit.log({
      action: 'journal.delete_draft',
      entityType: 'journal_entry',
      entityId: id,
    });
    return { deleted: true };
  }

  /**
   * Posts a DRAFT manual journal: validates period/accounts/balance,
   * allocates the JV number, flips to POSTED — one transaction.
   */
  async postDraft(id: bigint) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const userId = this.userId();

    await this.withRetry(() =>
      db.$transaction(async (tx) => {
        // Lock the draft row.
        const rows = (await tx.$queryRaw`
          SELECT id, status, source_type, entry_date, description, branch_id, voucher_type,
                 voucher_kind_id, entry_no, fiscal_period_id
          FROM journal_entries
          WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id}
          FOR UPDATE
        `) as {
          id: bigint;
          status: string;
          source_type: string;
          entry_date: Date;
          description: string | null;
          branch_id: bigint | null;
          voucher_type: 'JOURNAL' | 'RECEIPT_VOUCHER' | 'PAYMENT_VOUCHER';
          voucher_kind_id: bigint | null;
          entry_no: string | null;
          fiscal_period_id: bigint | null;
        }[];
        const draft = rows[0];
        if (!draft) throw DomainError.notFound('JournalEntry', id.toString());
        if (draft.status !== 'DRAFT') {
          throw new DomainError(ErrorCode.ENTRY_NOT_DRAFT, 'Entry is not a draft');
        }
        assertBranchAllowed(draft.branch_id);
        if (draft.source_type !== MANUAL_SOURCE) {
          throw new DomainError(
            ErrorCode.REVERSE_VIA_DOCUMENT,
            `This entry was generated by ${draft.source_type}; edit that document instead`,
          );
        }
        await this.documentLocks.assertNotLockedByOther(tx, 'JOURNAL_ENTRY', id);

        const lines = await tx.journalLine.findMany({
          where: { tenantId, journalEntryId: id },
          orderBy: { lineNo: 'asc' },
        });

        const entryDate = new Date(draft.entry_date);
        const period = await this.posting.resolveOpenPeriod(tx, tenantId, companyId, entryDate);

        const input: JournalLineInput[] = lines.map((l) => ({
          accountId: l.accountId,
          debit: l.debit.toString(),
          credit: l.credit.toString(),
          partyType: l.partyType,
          partyId: l.partyId,
          description: l.description,
          branchId: l.branchId,
          costCenterId: l.costCenterId,
        }));

        // A manual entry has a centre column: a flagged line needs a centre (ADR-024 §1.3).
        const normalized = await this.posting.validateLines(tx, tenantId, companyId, input, { requireCostCenters: true });
        let totalDebit = new Decimal(0);
        let totalCredit = new Decimal(0);
        for (const n of normalized) {
          totalDebit = totalDebit.plus(n.debit);
          totalCredit = totalCredit.plus(n.credit);
        }
        if (!totalDebit.eq(totalCredit)) {
          throw new DomainError(
            ErrorCode.UNBALANCED_ENTRY,
            `Entry is unbalanced: debit ${totalDebit.toString()} != credit ${totalCredit.toString()}`,
          );
        }

        if (draft.entry_no !== null) {
          await this.posting.assertNoReconciledStatementCoverage(tx, tenantId, [
            { entryDate, accountIds: normalized.map((line) => line.line.accountId) },
          ]);
        }

        if (draft.voucher_type !== 'JOURNAL') {
          await this.assertVoucherRules(tx, tenantId, companyId, draft.voucher_type, normalized);
        }

        // DB-08: the JOURNAL_ENTRY sequence row lock is held to COMMIT, so the
        // number is taken last, after every check has passed.
        const previousPeriod = draft.entry_no && draft.fiscal_period_id
          ? await tx.fiscalPeriod.findFirst({
              where: { tenantId, id: draft.fiscal_period_id, fiscalYear: { tenantId, companyId } },
              select: { fiscalYearId: true },
            })
          : null;
        const keepEntryNo = draft.entry_no !== null
          && previousPeriod?.fiscalYearId === period.fiscalYearId;
        let documentType = 'JOURNAL_ENTRY';
        if (!keepEntryNo && draft.voucher_kind_id !== null) {
          const kind = await tx.journalVoucherKind.findFirst({
            where: { tenantId, companyId, id: draft.voucher_kind_id },
            select: { code: true },
          });
          if (!kind) throw DomainError.notFound('JournalVoucherKind', draft.voucher_kind_id.toString());
          documentType = `VK:${kind.code}`;
        }
        const entryNo = keepEntryNo
          ? draft.entry_no!
          : await this.posting.allocateEntryNo(tx, tenantId, companyId, documentType, entryDate);

        await tx.journalEntry.update({
          where: { id },
          data: {
            status: 'POSTED',
            entryNo,
            fiscalPeriodId: period.id,
            totalDebit,
            totalCredit,
            postedAt: new Date(),
            postedBy: userId ?? null,
          },
        });
        await this.audit.log({
          action: 'journal.post',
          entityType: 'journal_entry',
          entityId: id,
          after: {
            id,
            entryNo,
            ...(draft.entry_no !== null && entryNo !== draft.entry_no
              ? { previousEntryNo: draft.entry_no }
              : {}),
          },
        }, tx);
        return { id, entryNo };
      }, POSTING_TX_OPTIONS),
    );

    return this.get(id);
  }

  async unpost(id: bigint, dto: UnpostJournalEntryDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);

    await this.withRetry(() =>
      db.$transaction(async (tx) => {
        const rows = (await tx.$queryRaw`
          SELECT id, source_type, is_opening, branch_id FROM journal_entries
          WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id}
          FOR UPDATE
        `) as { id: bigint; source_type: string; is_opening: boolean; branch_id: bigint | null }[];
        const original = rows[0];
        if (!original) throw DomainError.notFound('JournalEntry', id.toString());
        assertBranchAllowed(original.branch_id);
        await this.documentLocks.assertNotLockedByOther(tx, 'JOURNAL_ENTRY', id);
        if (original.source_type !== MANUAL_SOURCE) {
          throw new DomainError(
            ErrorCode.REVERSE_VIA_DOCUMENT,
            `This entry was generated by ${original.source_type}; unpost it through its document instead`,
          );
        }
        if (original.is_opening) {
          throw new DomainError(ErrorCode.REVERSE_VIA_DOCUMENT, 'Opening entries cannot be unposted');
        }

        const before = await tx.journalEntry.findFirst({
          where: { tenantId, companyId, id },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        });
        if (!before) throw DomainError.notFound('JournalEntry', id.toString());
        await this.posting.unpostEntry(tx, {
          tenantId,
          companyId,
          entryId: id,
        });
        await this.audit.log({
          action: 'journal.unpost',
          entityType: 'journal_entry',
          entityId: id,
          before: {
            entryNo: before.entryNo,
            date: before.entryDate.toISOString().slice(0, 10),
            description: before.description,
            totals: {
              debit: before.totalDebit.toString(),
              credit: before.totalCredit.toString(),
            },
            lines: before.lines.map((line) => ({
              accountId: line.accountId.toString(),
              debit: line.debit.toString(),
              credit: line.credit.toString(),
              partyType: line.partyType,
              partyId: line.partyId?.toString() ?? null,
              costCenterId: line.costCenterId?.toString() ?? null,
            })),
          },
          after: { reason: dto.reason },
        }, tx);
      }, POSTING_TX_OPTIONS),
    );
    return this.get(id);
  }

  /**
   * Reverses a POSTED entry: new entry posting_kind=REVERSAL, swapped
   * debit/credit, reversal date = supplied date in an OPEN period.
   */
  async reverse(id: bigint, dto: ReverseJournalEntryDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const userId = this.userId();

    const result = await this.withRetry(() =>
      db.$transaction(async (tx) => {
        // LEDGER-02: lock first, so this transaction's reads see a concurrent reversal.
        const rows = (await tx.$queryRaw`
          SELECT id, source_type, branch_id FROM journal_entries
          WHERE tenant_id = ${tenantId} ${currentCompanySqlFilter()} AND id = ${id}
          FOR UPDATE
        `) as { id: bigint; source_type: string; branch_id: bigint | null }[];
        const original = rows[0];
        if (!original) throw DomainError.notFound('JournalEntry', id.toString());
        assertBranchAllowed(original.branch_id);
        await this.documentLocks.assertNotLockedByOther(tx, 'JOURNAL_ENTRY', id);
        // Entries generated by a document (invoice, voucher, stock…) are
        // reversed through that document, so its stock, allocations and
        // status stay consistent with the books.
        if (original.source_type !== MANUAL_SOURCE && original.source_type !== OPENING_SOURCE) {
          throw new DomainError(
            ErrorCode.REVERSE_VIA_DOCUMENT,
            `This entry was generated by ${original.source_type}; reverse that document instead`,
          );
        }
        const result = await this.posting.reverseEntry(tx, {
          tenantId,
          companyId,
          entryId: original.id,
          reversalDate: new Date(dto.reversalDate),
          description: dto.description,
          postedBy: userId ?? null,
        });
        await this.audit.log({
          action: 'journal.reverse',
          entityType: 'journal_entry',
          entityId: id,
          after: { reversalId: result.id, entryNo: result.entryNo },
        }, tx);
        return result;
      }, POSTING_TX_OPTIONS),
    );

    return this.get(result.id);
  }

  /**
   * Guided opening-balance entry (§8.6): user supplies account lines; the
   * difference is plugged to OPENING_BALANCE_EQUITY and the entry posts
   * immediately as source_type=OPENING_ENTRY.
   */
  async createOpening(dto: CreateOpeningEntryDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const userId = this.userId();
    await this.assertAccountsExist(db, companyId, dto.lines);

    const result = await this.withRetry(() =>
      db.$transaction(async (tx) => {
        await this.assertParties(tx, companyId, dto.lines);
        // The lines' cost centres are checked and locked by postEntry, after the accounts (ADR-024 §1.4).
        const entryDate = new Date(dto.entryDate);
        const period = await this.posting.resolveOpenPeriod(tx, tenantId, companyId, entryDate);

        // D-3 / LEDGER-16: an opening entry is dated on the first day of its fiscal
        // year. A company that starts mid-year creates a fiscal year that starts on its go-live date.
        const year = await tx.fiscalYear.findFirst({
          where: { tenantId, companyId, startDate: { lte: entryDate }, endDate: { gte: entryDate } },
          select: { startDate: true },
        });
        if (year && year.startDate.getTime() !== entryDate.getTime()) {
          throw new DomainError(
            ErrorCode.OPENING_DATE_NOT_YEAR_START,
            'An opening entry is dated on the first day of its fiscal year',
            { fiscalYearStart: year.startDate.toISOString().slice(0, 10) },
          );
        }

        const mappings = await tx.accountMapping.findMany({
          where: { tenantId, companyId, mappingKey: { in: ['OPENING_BALANCE_EQUITY', 'INVENTORY'] } },
          select: { mappingKey: true, accountId: true },
        });
        const mapping = mappings.find((m) => m.mappingKey === 'OPENING_BALANCE_EQUITY');
        if (!mapping) {
          throw new DomainError(ErrorCode.INTERNAL, 'OPENING_BALANCE_EQUITY mapping missing');
        }

        // §8.6: the inventory account balance must equal the opening stock
        // value, which only an OPENING stock adjustment produces (with its
        // movements and costs). A manual line here would double-count it.
        const inventoryAccountId = mappings.find((m) => m.mappingKey === 'INVENTORY')?.accountId;
        if (inventoryAccountId !== undefined) {
          const lineNo = dto.lines.findIndex((l) => BigInt(l.accountId) === inventoryAccountId);
          if (lineNo >= 0) {
            throw new DomainError(
              ErrorCode.OPENING_INVENTORY_VIA_STOCK,
              'Enter opening stock through an OPENING stock adjustment, not on the inventory account',
              { line: lineNo + 1, accountId: inventoryAccountId.toString() },
            );
          }
        }

        const lines: JournalLineInput[] = dto.lines.map((l) => ({
          accountId: BigInt(l.accountId),
          debit: l.debit ?? '0',
          credit: l.credit ?? '0',
          partyType: l.partyType ?? null,
          partyId: l.partyId ? BigInt(l.partyId) : null,
          description: l.description ?? null,
          costCenterId: l.costCenterId ? BigInt(l.costCenterId) : null,
        }));

        // Plug the difference into OPENING_BALANCE_EQUITY.
        const { debit: td, credit: tc } = this.posting.totals(lines);
        const diff = td.minus(tc);
        if (!diff.isZero()) {
          lines.push(
            diff.gt(0)
              ? { accountId: mapping.accountId, credit: diff.toString() }
              : { accountId: mapping.accountId, debit: diff.abs().toString() },
          );
        }

        const entryNo = await this.posting.allocateEntryNo(
          tx,
          tenantId,
          companyId,
          'OPENING_ENTRY',
          entryDate,
        );

        // source_id stays NULL: the unique index treats NULLs as distinct,
        // and a company may enter its opening balances in several entries.
        // Double-submit protection comes from the mandatory Idempotency-Key
        // on this endpoint (@RequiresIdempotencyKey on the route).
        const result = await this.posting.postEntry(tx, {
          tenantId,
          companyId,
          entryDate,
          fiscalPeriodId: period.id,
          entryNo,
          sourceType: OPENING_SOURCE,
          sourceId: null,
          isOpening: true,
          description: dto.description ?? null,
          lines,
          postedBy: userId ?? null,
          requireCostCenters: true,
        });
        await this.audit.log({
          action: 'journal.opening_entry',
          entityType: 'journal_entry',
          entityId: result.id,
          after: { entryNo: result.entryNo },
        }, tx);
        return result;
      }, POSTING_TX_OPTIONS),
    );

    return this.get(result.id);
  }

  /**
   * Cash/bank voucher rules (سند قبض / سند صرف): a RECEIPT voucher must
   * debit a cash/bank account and must not credit one; a PAYMENT voucher
   * mirrors this. "Cash/bank" = account.controlType CASH or BANK.
   */
  private async assertVoucherRules(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    voucherType: 'RECEIPT_VOUCHER' | 'PAYMENT_VOUCHER',
    normalized: NormalizedLine[],
  ): Promise<void> {
    const ids = [...new Set(normalized.map((n) => n.line.accountId))];
    const accounts = await tx.account.findMany({
      where: { tenantId, companyId, id: { in: ids } },
      select: { id: true, controlType: true },
    });
    const controlById = new Map(accounts.map((a) => [a.id, a.controlType]));
    const isCashBank = (id: bigint) => {
      const ct = controlById.get(id);
      return ct === 'CASH' || ct === 'BANK';
    };

    const isReceipt = voucherType === 'RECEIPT_VOUCHER';
    const cashDebit = normalized.some((n) => n.debit.gt(0) && isCashBank(n.line.accountId));
    const cashCredit = normalized.some((n) => n.credit.gt(0) && isCashBank(n.line.accountId));

    if (isReceipt ? !cashDebit : !cashCredit) {
      throw new DomainError(
        ErrorCode.VALIDATION,
        isReceipt
          ? 'Receipt voucher requires a debit line on a cash/bank account'
          : 'Payment voucher requires a credit line on a cash/bank account',
      );
    }
    if (isReceipt ? cashCredit : cashDebit) {
      throw new DomainError(
        ErrorCode.VALIDATION,
        isReceipt
          ? 'Receipt voucher cannot credit a cash/bank account'
          : 'Payment voucher cannot debit a cash/bank account',
      );
    }
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isRetryable(err)) return fn();
      throw err;
    }
  }
}
