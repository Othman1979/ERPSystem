import { Injectable } from '@nestjs/common';
import { ClsServiceManager } from 'nestjs-cls';
import { AuditService } from '../../common/audit/audit.service.js';
import type { RequestContext } from '../../common/cls/cls.types.js';
import { Decimal, round6 } from '../../common/decimal/decimal.utils.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { findPage } from '../../common/paging/find-page.js';
import { orderByOf, pageWindow } from '../../common/paging/page-query.dto.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  BarcodeDto,
  CreateItemDto,
  CreateItemGroupDto,
  ItemUnitInputDto,
  UpdateItemDto,
  UpdateItemGroupDto,
} from './dto/inventory.dto.js';
import type { ListItemsQueryDto } from './dto/list-queries.dto.js';
import { isStocked, stockedItemKindFilter, type ItemKindValue } from '../../common/inventory/item-kind.js';
import { currentCompanyFilter, withAllCompanies } from '../../common/cls/current-company.js';
import { CodeSequenceService } from '../shared/code-sequence.service.js';
import { PERMISSIONS } from '../../common/permissions/permissions.js';

/**
 * Item catalog: groups, items, item units and barcodes (§7.4).
 * All lookups are tenant-scoped via tenantScopedPrisma.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly codeSequences: CodeSequenceService,
  ) {}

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

  // ------------------------------------------------------------------ groups

  listGroups() {
    const { db } = this.tenant();
    return db.itemGroup.findMany({ orderBy: { code: 'asc' } });
  }

  async createGroup(dto: CreateItemGroupDto) {
    const { tenantId, db } = this.tenant();
    if (dto.parentId) {
      const parent = await db.itemGroup.findFirst({ where: { id: BigInt(dto.parentId) } });
      if (!parent) throw DomainError.notFound('ItemGroup', dto.parentId);
    }
    try {
      const group = await db.itemGroup.create({
        data: {
          tenantId,
          code: dto.code,
          nameAr: dto.nameAr,
          nameEn: dto.nameEn ?? null,
          parentId: dto.parentId ? BigInt(dto.parentId) : null,
        },
      });
      await this.audit.log({
        action: 'item_group.create',
        entityType: 'item_group',
        entityId: group.id,
        after: { code: dto.code },
      });
      return group;
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Item group code already exists');
      }
      throw err;
    }
  }

  async updateGroup(id: bigint, dto: UpdateItemGroupDto) {
    const { db } = this.tenant();
    const existing = await db.itemGroup.findFirst({ where: { id } });
    if (!existing) throw DomainError.notFound('ItemGroup', id.toString());
    if (dto.isActive === false) {
      const items = await withAllCompanies(() => db.item.count({ where: { itemGroupId: id, isActive: true } }));
      if (items > 0) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'Cannot deactivate a group that has active items',
        );
      }
    }
    return db.itemGroup.update({ where: { id }, data: dto });
  }

  // -------------------------------------------------------------------- items

  /**
   * One numbered page of items (ADR-022). Master data: not limited to the
   * caller's branches (ADR-003 §10). `q` matches the code and both names.
   */
  async listItems(query: ListItemsQueryDto) {
    const { db } = this.tenant();
    const companyId = await this.companyId(db);
    const q = query.q;
    // stocked=true: STOCK and MANUFACTURED (ADR-031 §1); with an itemKind, that kind only when it is stocked.
    const stockedOnly = query.stocked === 'true';
    const kindFilter = query.itemKind
      ? stockedOnly && !isStocked(query.itemKind)
        ? { in: [] as ItemKindValue[] }
        : query.itemKind
      : stockedOnly
        ? stockedItemKindFilter()
        : undefined;
    // purchasable=true: never a RECIPE (ADR-032 §5), combined with any other kind filter.
    const notRecipe = query.purchasable === 'true' ? [{ itemKind: { not: 'RECIPE' as const } }] : [];
    const where: Prisma.ItemWhereInput = {
      companyId,
      ...(kindFilter !== undefined ? { itemKind: kindFilter } : {}),
      ...(notRecipe.length > 0 ? { AND: notRecipe } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive === 'true' } : {}),
      ...(q
        ? {
            OR: [
              { code: { contains: q } },
              { nameAr: { contains: q } },
              { nameEn: { contains: q } },
              // A scanned barcode finds its item (the pickers, ADR-022 §8).
              { barcodes: { some: { barcode: q } } },
            ],
          }
        : {}),
    };
    const orderBy = orderByOf<'code' | 'nameAr', Prisma.ItemOrderByWithRelationInput>(
      query.sort,
      'code',
      {
        code: (dir) => ({ code: dir }),
        nameAr: (dir) => ({ nameAr: dir }),
      },
      (dir) => ({ id: dir }),
    );
    return findPage(db, pageWindow(query), {
      rows: (tx, window) =>
        tx.item.findMany({
          where,
          include: {
            baseUnit: { select: { id: true, code: true, nameAr: true } },
            itemGroup: { select: { id: true, code: true, nameAr: true } },
            taxCategory: { select: { id: true, code: true, nameAr: true } },
            defaultWarehouse: { select: { id: true, code: true, nameAr: true } },
            _count: { select: { barcodes: true, units: true } },
          },
          orderBy,
          ...window,
        }),
      count: (tx) => tx.item.count({ where }),
    });
  }

  async getItem(id: bigint) {
    const { db } = this.tenant();
    const item = await db.item.findFirst({
      where: { id },
      include: {
        baseUnit: true,
        itemGroup: true,
        taxCategory: true,
        units: { include: { unit: true } },
        barcodes: { include: { itemUnit: { include: { unit: true } } } },
        costs: true,
        defaultWarehouse: { select: { id: true, code: true, nameAr: true } },
      },
    });
    if (!item) throw DomainError.notFound('Item', id.toString());
    return item;
  }

  private async validateItemRefs(
    db: ReturnType<PrismaService['forTenant']>,
    dto: {
      itemGroupId?: string;
      baseUnitId?: string;
      taxCategoryId?: string;
      defaultWarehouseId?: string | null;
    },
  ) {
    const group = dto.itemGroupId
      ? await db.itemGroup.findFirst({ where: { id: BigInt(dto.itemGroupId) } })
      : null;
    if (dto.itemGroupId && !group) {
      throw DomainError.notFound('ItemGroup', dto.itemGroupId);
    }
    if (dto.baseUnitId) {
      const unit = await db.unit.findFirst({
        where: { id: BigInt(dto.baseUnitId), isActive: true },
      });
      if (!unit) throw DomainError.notFound('Unit', dto.baseUnitId);
    }
    if (dto.taxCategoryId) {
      const tax = await db.taxCategory.findFirst({
        where: { id: BigInt(dto.taxCategoryId), isActive: true },
      });
      if (!tax) throw DomainError.notFound('TaxCategory', dto.taxCategoryId);
    }
    if (dto.defaultWarehouseId) {
      const wh = await db.warehouse.findFirst({
        where: { id: BigInt(dto.defaultWarehouseId), isActive: true },
      });
      if (!wh) throw DomainError.notFound('Warehouse', dto.defaultWarehouseId);
    }
  }

  async createItem(dto: CreateItemDto) {
    const { tenantId, db } = this.tenant();
    const companyId = await this.companyId(db);
    const cls = ClsServiceManager.getClsService<RequestContext>();
    if (dto.salePrice != null && !cls.get('permissions')?.has(PERMISSIONS.PRICE_MANAGE)) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Changing sale price requires price.manage', { field: 'salePrice' });
    }
    await this.validateItemRefs(db, dto);

    try {
      const item = await db.$transaction(async (tx) => {
        const code = dto.code?.trim() ? dto.code : await this.codeSequences.next(tx, tenantId, companyId, 'ITEM');
        const created = await tx.item.create({
          data: {
            tenantId,
            companyId,
            code,
            nameAr: dto.nameAr,
            nameEn: dto.nameEn ?? null,
            description: dto.description ?? null,
            itemGroupId: dto.itemGroupId ? BigInt(dto.itemGroupId) : null,
            itemKind: dto.itemKind ?? 'STOCK',
            baseUnitId: BigInt(dto.baseUnitId),
            taxCategoryId: dto.taxCategoryId ? BigInt(dto.taxCategoryId) : null,
            salePrice: dto.salePrice ?? null,
            purchasePrice: dto.purchasePrice ?? null,
            minStock: dto.minStock ?? '0',
            maxStock: dto.maxStock ?? null,
            defaultWarehouseId: dto.defaultWarehouseId ? BigInt(dto.defaultWarehouseId) : null,
            salePriceIncludesTax: dto.salePriceIncludesTax ?? false,
            imageUrl: dto.imageUrl ?? null,
            createdBy: cls.get('userId') ?? null,
          },
        });
        if (dto.units?.length) {
          await this.replaceItemUnits(tx, tenantId, created.id, dto.units);
        }
        return created;
      });
      await this.audit.log({
        action: 'item.create',
        entityType: 'item',
        entityId: item.id,
        after: { code: item.code, nameAr: dto.nameAr },
      });
      return this.getItem(item.id);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Item code already exists');
      }
      throw err;
    }
  }

  async updateItem(id: bigint, dto: UpdateItemDto) {
    const { tenantId, db } = this.tenant();
    const cls = ClsServiceManager.getClsService<RequestContext>();
    const existing = await db.item.findFirst({ where: { id } });
    if (!existing) throw DomainError.notFound('Item', id.toString());
    const salePriceChanged =
      dto.salePrice !== undefined &&
      (dto.salePrice === null
        ? existing.salePrice !== null
        : existing.salePrice === null || !existing.salePrice.equals(dto.salePrice));
    if (salePriceChanged && !cls.get('permissions')?.has(PERMISSIONS.PRICE_MANAGE)) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Changing sale price requires price.manage', { field: 'salePrice' });
    }
    const itemKind = dto.itemKind ?? existing.itemKind;
    const itemGroupChanged = dto.itemGroupId !== undefined
      && (dto.itemGroupId ?? null) !== (existing.itemGroupId?.toString() ?? null);
    const baseUnitChanged = dto.baseUnitId !== undefined && BigInt(dto.baseUnitId) !== existing.baseUnitId;
    const taxCategoryChanged = dto.taxCategoryId !== undefined
      && (dto.taxCategoryId ?? null) !== (existing.taxCategoryId?.toString() ?? null);
    const defaultWarehouseChanged = dto.defaultWarehouseId !== undefined
      && (dto.defaultWarehouseId ?? null) !== (existing.defaultWarehouseId?.toString() ?? null);

    if (!isStocked(itemKind) && dto.defaultWarehouseId) {
      throw new DomainError(ErrorCode.VALIDATION, 'Only stocked items can have a default warehouse', {
        field: 'defaultWarehouseId',
      });
    }
    await this.validateItemRefs(db, {
      ...(itemGroupChanged ? { itemGroupId: dto.itemGroupId ?? undefined } : {}),
      ...(baseUnitChanged ? { baseUnitId: dto.baseUnitId } : {}),
      ...(taxCategoryChanged ? { taxCategoryId: dto.taxCategoryId ?? undefined } : {}),
      ...(defaultWarehouseChanged ? { defaultWarehouseId: dto.defaultWarehouseId ?? undefined } : {}),
    });

    const code = dto.code?.trim();
    try {
      return await db.$transaction(async (tx) => {
        if (dto.itemKind !== undefined || dto.baseUnitId !== undefined) {
          await tx.$queryRaw<Array<{ id: bigint }>>`
            SELECT id
            FROM items
            WHERE tenant_id = ${tenantId} AND id = ${id}
            FOR UPDATE
          `;
        }
        const current = await tx.item.findFirst({ where: { tenantId, id } });
        if (!current) throw DomainError.notFound('Item', id.toString());

        const currentItemKind = dto.itemKind ?? current.itemKind;
        const currentBaseUnitId = dto.baseUnitId ?? current.baseUnitId.toString();
        const kindChanged = currentItemKind !== current.itemKind;
        const baseUnitChangedInTx = BigInt(currentBaseUnitId) !== current.baseUnitId;
        const defaultWarehouseId = !isStocked(currentItemKind)
          ? null
          : dto.defaultWarehouseId === undefined
            ? current.defaultWarehouseId?.toString() ?? null
            : dto.defaultWarehouseId;

        if (!isStocked(currentItemKind) && dto.defaultWarehouseId) {
          throw new DomainError(ErrorCode.VALIDATION, 'Only stocked items can have a default warehouse', {
            field: 'defaultWarehouseId',
          });
        }

        if (kindChanged || baseUnitChangedInTx) {
          const used = await tx.item.findFirst({
            where: { tenantId, id },
            select: {
              _count: {
                select: {
                  movements: true,
                  consignmentSales: true,
                  adjustmentLines: true,
                  transferLines: true,
                  countLines: true,
                  salesInvoiceLines: true,
                  purchaseInvoiceLines: true,
                  salesReturnLines: true,
                  purchaseReturnLines: true,
                  goodsNoteLines: true,
                  purchaseRequestLines: true,
                  purchaseQuoteLines: true,
                  purchaseOrderLines: true,
                  issueRequestLines: true,
                  boms: true,
                  bomLines: true,
                  productionVouchers: true,
                  productionVoucherLines: true,
                  salesLineComponents: true,
                  salesQuoteLines: true,
                  salesOrderLines: true,
                },
              },
            },
          });
          const [balance, cost] = await Promise.all([
            tx.stockBalance.findFirst({
              where: { tenantId, itemId: id, qtyOnHand: { not: '0' } },
              select: { id: true },
            }),
            tx.itemCost.findFirst({
              where: {
                tenantId,
                itemId: id,
                OR: [
                  { totalQty: { not: '0' } },
                  { totalValue: { not: '0' } },
                  { avgCost: { not: '0' } },
                ],
              },
              select: { id: true },
            }),
          ]);
          if (Object.values(used?._count ?? {}).some((count) => count > 0) || balance || cost) {
            throw new DomainError(
              ErrorCode.ITEM_IN_USE,
              'Item kind and base unit cannot change after the item is used in a document or movement',
              { field: kindChanged ? 'itemKind' : 'baseUnitId' },
            );
          }
        }

        if (baseUnitChangedInTx) {
          const alternative = await tx.itemUnit.findFirst({
            where: { tenantId, itemId: id, unitId: BigInt(currentBaseUnitId) },
            select: { id: true },
          });
          if (alternative) {
            throw new DomainError(
              ErrorCode.VALIDATION,
              'The base unit cannot also be an alternative unit',
              { field: 'baseUnitId' },
            );
          }
        }

        if (dto.isActive === false && current.isActive) {
          const stock = await tx.stockBalance.findFirst({
            where: { tenantId, itemId: id, qtyOnHand: { not: '0' } },
            select: { id: true },
          });
          if (stock) {
            throw new DomainError(
              ErrorCode.CONFLICT,
              `Item ${current.code} has stock on hand and cannot be deactivated`,
            );
          }
        }

        const {
          code: _code,
          itemKind: _itemKind,
          baseUnitId: _baseUnitId,
          itemGroupId: dtoGroupId,
          taxCategoryId: dtoTaxCategoryId,
          defaultWarehouseId: dtoWarehouseId,
          ...rest
        } = dto;
        const updated = await tx.item.update({
          where: { id, tenantId },
          data: {
            ...rest,
            ...(code !== undefined ? { code } : {}),
            ...(dto.itemKind !== undefined ? { itemKind: currentItemKind } : {}),
            ...(dto.baseUnitId !== undefined ? { baseUnitId: BigInt(currentBaseUnitId) } : {}),
            ...(dtoGroupId !== undefined ? { itemGroupId: dtoGroupId ? BigInt(dtoGroupId) : null } : {}),
            ...(dtoTaxCategoryId !== undefined
              ? { taxCategoryId: dtoTaxCategoryId ? BigInt(dtoTaxCategoryId) : null }
              : {}),
            ...(dtoWarehouseId !== undefined || !isStocked(currentItemKind)
              ? { defaultWarehouseId: defaultWarehouseId ? BigInt(defaultWarehouseId) : null }
              : {}),
            updatedBy: cls.get('userId') ?? null,
          },
        });
        const fields = [
          'code', 'nameAr', 'nameEn', 'description', 'itemGroupId', 'itemKind', 'baseUnitId',
          'taxCategoryId', 'salePrice', 'purchasePrice', 'minStock', 'maxStock', 'defaultWarehouseId',
          'salePriceIncludesTax', 'imageUrl', 'isActive',
        ] as const;
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        const auditValue = (value: unknown): unknown =>
          value instanceof Date
            ? value.toISOString()
            : typeof value === 'bigint'
              ? value.toString()
              : value instanceof Decimal
                ? value.toString()
                : value;
        for (const field of fields) {
          const oldValue = auditValue(current[field]);
          const newValue = auditValue(updated[field]);
          if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
          before[field] = oldValue;
          after[field] = newValue;
        }
        await this.audit.log({
          action: 'item.update',
          entityType: 'item',
          entityId: id,
          before,
          after,
        }, tx);
        return updated;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Item code already exists', { field: 'code' });
      }
      throw err;
    }
  }

  // ------------------------------------------------------------ item units

  /**
   * Replaces the unit set of an item in place: existing rows (matched on unitId)
   * are updated so their ids stay stable for invoice lines and barcodes; units
   * missing from the request are deleted unless still referenced.
   */
  async replaceItemUnits(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    itemId: bigint,
    units: ItemUnitInputDto[],
  ) {
    // Normalise every factor to 6 dp first; a factor that rounds to 0 is rejected.
    const normalised = units.map((u) => {
      const factor = round6(new Decimal(u.factorToBase));
      if (!factor.gt(0)) {
        throw new DomainError(ErrorCode.VALIDATION, 'factorToBase must be > 0');
      }
      return { input: u, unitId: BigInt(u.unitId), factor };
    });

    const requestedUnitIds = new Set(normalised.map((n) => n.unitId.toString()));
    const existingRows = await tx.itemUnit.findMany({
      where: { tenantId, itemId },
      select: { id: true, unitId: true, unit: { select: { code: true } } },
    });
    for (const row of existingRows) {
      if (requestedUnitIds.has(row.unitId.toString())) continue;
      await this.assertItemUnitNotReferenced(tx, tenantId, row.id, row.unit.code);
      await tx.itemUnit.delete({ where: { tenantId_id: { tenantId, id: row.id } } });
    }

    for (const { input: u, unitId, factor } of normalised) {
      const unit = await tx.unit.findFirst({
        where: { tenantId, id: unitId, isActive: true },
      });
      if (!unit) throw DomainError.notFound('Unit', u.unitId);

      const existing = await tx.itemUnit.findFirst({
        where: { tenantId, itemId, unitId },
        select: { id: true, factorToBase: true },
      });
      if (existing) {
        if (!existing.factorToBase.eq(factor)) {
          await this.assertFactorChangeAllowed(tx, tenantId, existing.id, unit.code);
        }
        await tx.itemUnit.update({
          where: { tenantId_id: { tenantId, id: existing.id } },
          data: {
            factorToBase: factor,
            isDefaultSale: u.isDefaultSale ?? false,
            isDefaultPurchase: u.isDefaultPurchase ?? false,
          },
        });
      } else {
        await tx.itemUnit.create({
          data: {
            tenantId,
            itemId,
            unitId,
            factorToBase: factor,
            isDefaultSale: u.isDefaultSale ?? false,
            isDefaultPurchase: u.isDefaultPurchase ?? false,
          },
        });
      }
    }
  }

  /** Refuses removal of an item unit that invoice lines or barcodes still point to. */
  private async assertItemUnitNotReferenced(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    itemUnitId: bigint,
    unitCode: string,
  ) {
    const salesLines = await tx.salesInvoiceLine.count({ where: { tenantId, itemUnitId } });
    const purchaseLines = await tx.purchaseInvoiceLine.count({ where: { tenantId, itemUnitId } });
    const barcodes = await tx.itemBarcode.count({ where: { tenantId, itemUnitId } });
    if (salesLines + purchaseLines + barcodes > 0) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        `Unit ${unitCode} is used by documents or barcodes and cannot be removed`,
      );
    }
  }

  /** Refuses a factor change for a unit any invoice line uses: a draft keeps the qty_base of the old factor. */
  private async assertFactorChangeAllowed(
    tx: Prisma.TransactionClient,
    tenantId: bigint,
    itemUnitId: bigint,
    unitCode: string,
  ) {
    const postedSales = await tx.salesInvoiceLine.count({
      where: { tenantId, itemUnitId },
    });
    const postedPurchases = await tx.purchaseInvoiceLine.count({
      where: { tenantId, itemUnitId },
    });
    if (postedSales + postedPurchases > 0) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        `Unit ${unitCode} is used by documents and its factor cannot be changed`,
      );
    }
  }

  async setItemUnits(itemId: bigint, units: ItemUnitInputDto[]) {
    const { tenantId, db } = this.tenant();
    const item = await db.item.findFirst({ where: { id: itemId } });
    if (!item) throw DomainError.notFound('Item', itemId.toString());
    await db.$transaction((tx) => this.replaceItemUnits(tx, tenantId, itemId, units));
    return this.getItem(itemId);
  }

  // -------------------------------------------------------------- barcodes

  async addBarcode(itemId: bigint, dto: BarcodeDto) {
    const { tenantId, db } = this.tenant();
    const item = await db.item.findFirst({ where: { id: itemId } });
    if (!item) throw DomainError.notFound('Item', itemId.toString());
    if (dto.itemUnitId) {
      const iu = await db.itemUnit.findFirst({
        where: { tenantId, id: BigInt(dto.itemUnitId), itemId },
      });
      if (!iu) throw DomainError.notFound('ItemUnit', dto.itemUnitId);
    }
    try {
      return await db.itemBarcode.create({
        data: {
          tenantId,
          itemId,
          itemUnitId: dto.itemUnitId ? BigInt(dto.itemUnitId) : null,
          barcode: dto.barcode,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Barcode already exists');
      }
      throw err;
    }
  }

  async removeBarcode(barcodeId: bigint) {
    const { db } = this.tenant();
    const bc = await db.itemBarcode.findFirst({ where: { id: barcodeId } });
    if (!bc) throw DomainError.notFound('ItemBarcode', barcodeId.toString());
    await db.itemBarcode.delete({ where: { id: barcodeId } });
    return { deleted: true };
  }

  async findByBarcode(barcode: string) {
    const { db } = this.tenant();
    const bc = await db.itemBarcode.findFirst({
      where: { barcode },
      include: {
        item: {
          include: {
            baseUnit: { select: { code: true, nameAr: true } },
            units: { include: { unit: { select: { code: true, nameAr: true } } } },
          },
        },
      },
    });
    if (!bc) throw DomainError.notFound('ItemBarcode', barcode);
    return bc.item;
  }

  // ------------------------------------------------- document lines (exports)

  /**
   * What a document line needs from the catalog, for another module (module
   * boundary): the company's active items asked for, with their tax category
   * rate; the active item units asked for, with their item and factor; and the
   * default tax category. Ids that are not found (another tenant's, inactive)
   * are simply absent: the caller refuses its own line. Pass the caller's
   * transaction (tenant-scoped) to read on its connection instead of a second one.
   */
  async itemsForLines(itemIds: bigint[], itemUnitIds: bigint[], tx?: Prisma.TransactionClient): Promise<CatalogLineRefs> {
    const { tenantId, db: tenantDb } = this.tenant();
    const db = tx ?? tenantDb;
    const company = await db.company.findFirst({ where: { tenantId, isActive: true, ...currentCompanyFilter() }, orderBy: { id: 'asc' }, select: { id: true } });
    if (!company) throw new DomainError(ErrorCode.INTERNAL, 'Tenant has no active company');
    const companyId = company.id;
    const items = itemIds.length
      ? await db.item.findMany({
          where: { tenantId, companyId, id: { in: [...new Set(itemIds)] }, isActive: true },
          select: {
            id: true,
            code: true,
            itemKind: true,
            taxCategoryId: true,
            taxCategory: { select: { id: true, rate: true, isActive: true } },
          },
        })
      : [];
    const units = itemUnitIds.length
      ? await db.itemUnit.findMany({
          where: { tenantId, id: { in: [...new Set(itemUnitIds)] }, isActive: true },
          select: { id: true, itemId: true, factorToBase: true },
        })
      : [];
    const defaultTax = await db.taxCategory.findFirst({
      where: { tenantId, isDefault: true, isActive: true },
      select: { id: true, rate: true },
    });
    return {
      items: new Map(
        items.map((i) => [
          i.id,
          {
            id: i.id,
            code: i.code,
            itemKind: i.itemKind,
            taxCategory: i.taxCategory?.isActive ? { id: i.taxCategory.id, rate: new Decimal(i.taxCategory.rate.toString()) } : null,
          },
        ]),
      ),
      units: new Map(units.map((u) => [u.id, { id: u.id, itemId: u.itemId, factorToBase: new Decimal(u.factorToBase.toString()) }])),
      defaultTax: defaultTax ? { id: defaultTax.id, rate: new Decimal(defaultTax.rate.toString()) } : null,
    };
  }
}

/** See CatalogService.itemsForLines. */
export interface CatalogLineRefs {
  items: Map<bigint, { id: bigint; code: string; itemKind: ItemKindValue; taxCategory: { id: bigint; rate: Decimal } | null }>;
  units: Map<bigint, { id: bigint; itemId: bigint; factorToBase: Decimal }>;
  defaultTax: { id: bigint; rate: Decimal } | null;
}
