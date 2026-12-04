import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  CODE_SEQUENCE_PADDING,
  CODE_SEQUENCE_PREFIXES,
  type CodeSequenceEntityType,
} from '../accounting/chart-template.js';
import { DocumentSupportService } from './document-support.service.js';

const CODE_TABLES: Record<CodeSequenceEntityType, string> = {
  CUSTOMER: 'parties',
  SUPPLIER: 'parties',
  ITEM: 'items',
  WAREHOUSE: 'warehouses',
  EMPLOYEE: 'employees',
  COST_CENTER: 'cost_centers',
  CASH_BOX: 'cash_boxes',
};
const MAX_ALLOCATION_ATTEMPTS = 1000;
const MAX_INT = 2_147_483_647;

type SequenceRow = {
  id: bigint;
  prefix: string;
  nextNumber: number;
  padding: number;
};

type QueryClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatCode(prefix: string, number: number, padding: number): string {
  return `${prefix}${String(number).padStart(padding, '0')}`;
}

function isUniqueConflict(err: unknown): boolean {
  return (err as { code?: string }).code === 'P2002';
}

@Injectable()
export class CodeSequenceService {
  constructor(
    private readonly support: DocumentSupportService,
    private readonly audit: AuditService,
  ) {}

  async next(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
  ): Promise<string> {
    const sequence = await this.ensureSequence(tx, tenantId, companyId, entityType);
    let nextNumber = sequence.nextNumber;

    for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt += 1) {
      if (nextNumber >= MAX_INT) {
        throw new DomainError(ErrorCode.CONFLICT, 'The code sequence has reached its maximum number');
      }
      const code = formatCode(sequence.prefix, nextNumber, sequence.padding);
      if (!(await this.isCodeUsed(tx, tenantId, companyId, entityType, code))) {
        await tx.codeSequence.updateMany({
          where: { tenantId, companyId, id: sequence.id },
          data: { nextNumber: nextNumber + 1 },
        });
        return code;
      }
      nextNumber += 1;
    }

    throw new DomainError(ErrorCode.CONFLICT, 'Could not allocate a unique master-data code');
  }

  async list() {
    const { tenantId, companyId, db } = await this.context();
    const configured = await db.codeSequence.findMany({ where: { tenantId, companyId } });
    const byType = new Map(configured.map((row) => [row.entityType, row]));

    return Promise.all(
      Object.entries(CODE_SEQUENCE_PREFIXES).map(async ([entityType, defaultPrefix]) => {
        const type = entityType as CodeSequenceEntityType;
        const row = byType.get(type);
        const prefix = row?.prefix ?? defaultPrefix;
        const padding = row?.padding ?? CODE_SEQUENCE_PADDING;
        const highestUsed = await this.highestUsed(db, tenantId, companyId, type, prefix);
        const nextNumber = await this.nextAvailable(
          db,
          tenantId,
          companyId,
          type,
          prefix,
          padding,
          row ? row.nextNumber : highestUsed + 1,
        );

        return {
          entityType: type,
          prefix,
          nextNumber,
          padding,
          preview: formatCode(prefix, nextNumber, padding),
          highestUsed,
        };
      }),
    );
  }

  async update(entityType: CodeSequenceEntityType, dto: { prefix?: string; nextNumber?: number; padding?: number }) {
    if (dto.prefix === undefined && dto.nextNumber === undefined && dto.padding === undefined) {
      throw new DomainError(ErrorCode.VALIDATION, 'At least one sequence field must be provided');
    }
    const { tenantId, companyId, db } = await this.context();
    const result = await db.$transaction(async (tx) => {
      const sequence = await this.ensureSequence(tx, tenantId, companyId, entityType);
      const prefix = dto.prefix ?? sequence.prefix;
      const highestUsed = await this.highestUsed(tx, tenantId, companyId, entityType, prefix);
      if (dto.nextNumber !== undefined && dto.nextNumber <= highestUsed) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'nextNumber must be greater than the highest code already used with this prefix',
          { field: 'nextNumber', highestUsed },
        );
      }

      const before = {
        prefix: sequence.prefix,
        nextNumber: sequence.nextNumber,
        padding: sequence.padding,
      };
      const updated = await tx.codeSequence.update({
        where: { tenantId_id: { tenantId, id: sequence.id } },
        data: {
          ...dto,
          ...(dto.prefix !== undefined && dto.nextNumber === undefined && sequence.nextNumber <= highestUsed
            ? { nextNumber: highestUsed + 1 }
            : {}),
        },
      });
      return {
        before,
        updated,
        highestUsed,
      };
    });

    await this.audit.log({
      action: 'code_sequence.update',
      entityType: 'code_sequence',
      entityId: result.updated.id,
      before: { entityType, ...result.before },
      after: { entityType, prefix: result.updated.prefix, nextNumber: result.updated.nextNumber, padding: result.updated.padding },
    });

    return {
      entityType,
      prefix: result.updated.prefix,
      nextNumber: result.updated.nextNumber,
      padding: result.updated.padding,
      preview: formatCode(result.updated.prefix, result.updated.nextNumber, result.updated.padding),
      highestUsed: result.highestUsed,
    };
  }

  private async context() {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    return { tenantId, companyId, db };
  }

  private async ensureSequence(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
  ): Promise<SequenceRow> {
    const existing = await this.lockSequence(tx, tenantId, companyId, entityType);
    if (existing) return existing;

    const prefix = CODE_SEQUENCE_PREFIXES[entityType];
    const nextNumber = (await this.highestUsed(tx, tenantId, companyId, entityType, prefix)) + 1;
    if (nextNumber > MAX_INT) {
      throw new DomainError(ErrorCode.CONFLICT, 'The code sequence has reached its maximum number');
    }

    try {
      const created = await tx.codeSequence.create({
        data: {
          tenantId,
          companyId,
          entityType,
          prefix,
          nextNumber,
          padding: CODE_SEQUENCE_PADDING,
        },
      });
      return created;
    } catch (err) {
      if (!isUniqueConflict(err)) throw err;
      const concurrent = await this.lockSequence(tx, tenantId, companyId, entityType);
      if (!concurrent) throw err;
      return concurrent;
    }
  }

  private async lockSequence(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
  ): Promise<SequenceRow | undefined> {
    const rows = await tx.$queryRaw<SequenceRow[]>`
      SELECT id, prefix, next_number AS nextNumber, padding
      FROM code_sequences
      WHERE tenant_id = ${tenantId} AND company_id = ${companyId} AND entity_type = ${entityType}
      FOR UPDATE
    `;
    return rows[0];
  }

  private async highestUsed(
    db: QueryClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
    prefix: string,
  ): Promise<number> {
    const table = Prisma.raw(CODE_TABLES[entityType]);
    const pattern = `^${escapeRegex(prefix)}([0-9]+)$`;
    const rows = await db.$queryRaw<Array<{ highestUsed: bigint | number | null }>>(Prisma.sql`
      SELECT MAX(CAST(SUBSTRING(code, CHAR_LENGTH(${prefix}) + 1) AS UNSIGNED)) AS highestUsed
      FROM ${table}
      WHERE tenant_id = ${tenantId} AND company_id = ${companyId} AND code REGEXP ${pattern}
    `);
    return Number(rows[0]?.highestUsed ?? 0);
  }

  private async isCodeUsed(
    db: QueryClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
    code: string,
  ): Promise<boolean> {
    const table = Prisma.raw(CODE_TABLES[entityType]);
    const rows = await db.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id
      FROM ${table}
      WHERE tenant_id = ${tenantId} AND company_id = ${companyId} AND code = ${code}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  private async nextAvailable(
    db: QueryClient,
    tenantId: bigint,
    companyId: bigint,
    entityType: CodeSequenceEntityType,
    prefix: string,
    padding: number,
    start: number,
  ): Promise<number> {
    let candidate = start;
    for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt += 1) {
      if (candidate >= MAX_INT) {
        throw new DomainError(ErrorCode.CONFLICT, 'The code sequence has reached its maximum number');
      }
      if (!(await this.isCodeUsed(db, tenantId, companyId, entityType, formatCode(prefix, candidate, padding)))) {
        return candidate;
      }
      candidate += 1;
    }
    throw new DomainError(ErrorCode.CONFLICT, 'Could not preview a unique master-data code');
  }
}
