import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * Allocates the next document number from document_sequences for the fiscal
 * year covering `date` (BUILD_PLAN §11). The sequence row is locked FOR UPDATE
 * inside `tx`, so numbers are gapless: a transaction that fails gives its
 * number back with the rollback.
 *
 * Shared by PostingService (posted documents) and the phase 12 documents,
 * numbered at approval or when sent (ADR-025 §8), which post nothing and so
 * do not depend on the journal module.
 */
export async function allocateDocumentNo(
  tx: Prisma.TransactionClient,
  tenantId: bigint,
  companyId: bigint,
  documentType: string,
  date: Date,
): Promise<string> {
  const fiscalYear = await tx.fiscalYear.findFirst({
    where: {
      tenantId,
      companyId,
      startDate: { lte: date },
      endDate: { gte: date },
    },
  });
  if (!fiscalYear) {
    const dateOnly = date.toISOString().slice(0, 10);
    throw new DomainError(ErrorCode.FISCAL_PERIOD_MISSING, 'No fiscal year covers this date', { date: dateOnly });
  }

  const lockSequence = () => tx.$queryRaw<
    { id: bigint; prefix: string; next_number: number; padding: number }[]
  >`
    SELECT id, prefix, next_number, padding
    FROM document_sequences
    WHERE tenant_id = ${tenantId}
      AND company_id = ${companyId}
      AND document_type = ${documentType}
      AND fiscal_year_id = ${fiscalYear.id}
    FOR UPDATE
  `;
  let rows = await lockSequence();
  if (!rows[0] && documentType.startsWith('VK:')) {
    const code = documentType.slice(3);
    const kind = await tx.journalVoucherKind.findFirst({
      where: { tenantId, companyId, code },
      select: { prefix: true, startNumber: true, padding: true },
    });
    if (!kind) throw DomainError.notFound('JournalVoucherKind', code);
    try {
      await tx.documentSequence.create({
        data: {
          tenantId,
          companyId,
          documentType,
          fiscalYearId: fiscalYear.id,
          prefix: `${kind.prefix}-${fiscalYear.code}`,
          nextNumber: kind.startNumber,
          padding: kind.padding,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
    }
    rows = await lockSequence();
  }

  const seq = rows[0];
  if (!seq) {
    throw new DomainError(
      ErrorCode.VALIDATION,
      `No document sequence for type ${documentType} in fiscal year ${fiscalYear.code}`,
    );
  }

  const padded = String(seq.next_number).padStart(seq.padding, '0');
  await tx.documentSequence.update({
    where: { id: seq.id },
    data: { nextNumber: { increment: 1 } },
  });

  // prefix already contains "{PREFIX}-{YEARCODE}" from provisioning.
  return `${seq.prefix}-${padded}`;
}
