import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { Decimal, round3 } from '../../common/decimal/decimal.utils.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { Prisma } from '../../generated/prisma/client.js';
import { pageWindow } from '../../common/paging/page-query.dto.js';
import { branchWhere } from '../../common/branch/branch-context.js';
import { EXPORT_LIMITS } from '../printing/printing.service.js';
import { DocumentSupportService } from './document-support.service.js';
import type {
  CreatePriceListDto,
  UpdateItemPricesDto,
  UpdatePriceListDto,
  PriceListsReportQueryDto,
} from '../price-lists/price-lists.dto.js';
import { resolvePrice, type StoredPrice } from './price-resolver.js';

const SYSTEM_LISTS = [
  { code: 'RETAIL', nameAr: 'التجزئة', nameEn: 'Retail' },
  { code: 'WHOLESALE', nameAr: 'الجملة', nameEn: 'Wholesale' },
] as const;

type PriceDb = Pick<Prisma.TransactionClient, 'priceList'>;

@Injectable()
export class PriceListsService {
  constructor(
    private readonly support: DocumentSupportService,
    private readonly audit: AuditService,
  ) {}

  private async ensureSystemLists(db: PriceDb, tenantId: bigint, companyId: bigint) {
    await db.priceList.createMany({
      data: SYSTEM_LISTS.map((list) => ({
        tenantId,
        companyId,
        ...list,
        isSystem: true,
        isActive: true,
      })),
      skipDuplicates: true,
    });
  }

  async list() {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const lists = await db.priceList.findMany({
      where: { companyId },
      orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
    });
    const ids = lists.map((list) => list.id);
    if (ids.length === 0) return [];
    const [pricedItems, invoiceCounts, quoteCounts, orderCounts, partyCounts] = await Promise.all([
      db.itemPrice.groupBy({
        by: ['priceListId', 'itemId'],
        where: { companyId, priceListId: { in: ids } },
      }),
      db.salesInvoice.groupBy({
        by: ['priceListId'],
        where: { companyId, priceListId: { in: ids }, AND: [branchWhere()] },
        _count: { _all: true },
      }),
      db.salesQuote.groupBy({
        by: ['priceListId'],
        where: { companyId, priceListId: { in: ids }, AND: [branchWhere()] },
        _count: { _all: true },
      }),
      db.salesOrder.groupBy({
        by: ['priceListId'],
        where: { companyId, priceListId: { in: ids }, AND: [branchWhere()] },
        _count: { _all: true },
      }),
      db.party.groupBy({
        by: ['defaultPriceListId'],
        where: { companyId, defaultPriceListId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const countByList = (rows: { priceListId: bigint | null; _count: { _all: number } }[]) =>
      new Map(rows.map((row) => [row.priceListId?.toString() ?? '', row._count._all]));
    const invoices = countByList(invoiceCounts);
    const quotes = countByList(quoteCounts);
    const orders = countByList(orderCounts);
    const parties = new Map(partyCounts.map((row) => [row.defaultPriceListId?.toString() ?? '', row._count._all]));
    const itemCounts = new Map<string, number>();
    for (const row of pricedItems) {
      const key = row.priceListId.toString();
      itemCounts.set(key, (itemCounts.get(key) ?? 0) + 1);
    }
    return lists.map((list) => {
      const key = list.id.toString();
      return {
        ...list,
        usageCount: {
          pricedItems: itemCounts.get(key) ?? 0,
          documents: (invoices.get(key) ?? 0) + (quotes.get(key) ?? 0) + (orders.get(key) ?? 0),
          parties: parties.get(key) ?? 0,
        },
      };
    });
  }

  async create(dto: CreatePriceListDto) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const code = dto.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,30}$/.test(code)) {
      throw new DomainError(ErrorCode.VALIDATION, 'code must use A-Z, 0-9, underscore or hyphen', { field: 'code' });
    }
    if (SYSTEM_LISTS.some((list) => list.code === code)) {
      throw new DomainError(ErrorCode.CONFLICT, 'System price list code is reserved', { field: 'code' });
    }
    try {
      const list = await db.priceList.create({
        data: {
          tenantId,
          companyId,
          code,
          nameAr: dto.nameAr.trim(),
          nameEn: dto.nameEn?.trim() || null,
          createdBy: this.support.userId() ?? null,
        },
      });
      await this.audit.log({
        action: 'price_list.create',
        entityType: 'price_list',
        entityId: list.id,
        after: { code: list.code, nameAr: list.nameAr, nameEn: list.nameEn },
      });
      return list;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw new DomainError(ErrorCode.CONFLICT, 'Price list code already exists', { field: 'code' });
      }
      throw error;
    }
  }

  async update(id: bigint, dto: UpdatePriceListDto) {
    const { db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    const before = await db.priceList.findFirst({ where: { id, companyId } });
    if (!before) throw DomainError.notFound('PriceList', id.toString());
    if (before.isSystem && dto.isActive === false) {
      throw new DomainError(ErrorCode.VALIDATION, 'System price lists must remain active', { field: 'isActive' });
    }
    const data = {
      ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr.trim() } : {}),
      ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn?.trim() || null } : {}),
      ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
    };
    const updated = await db.priceList.update({ where: { id: before.id }, data });
    await this.audit.log({
      action: 'price_list.update',
      entityType: 'price_list',
      entityId: id,
      before: { nameAr: before.nameAr, nameEn: before.nameEn, isActive: before.isActive },
      after: { nameAr: updated.nameAr, nameEn: updated.nameEn, isActive: updated.isActive },
    });
    return updated;
  }

  async itemPrices(itemId: bigint) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const item = await db.item.findFirst({
      where: { id: itemId, companyId },
      select: { baseUnitId: true, salePrice: true },
    });
    if (!item) throw DomainError.notFound('Item', itemId.toString());
    const rows = await db.itemPrice.findMany({
      where: { itemId, companyId },
      orderBy: [{ priceListId: 'asc' }, { unitId: 'asc' }],
    });
    const [lists, itemUnits] = await Promise.all([
      db.priceList.findMany({
        where: {
          companyId,
          OR: [{ isActive: true }, { id: { in: rows.map((row) => row.priceListId) } }],
        },
        orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
      }),
      db.itemUnit.findMany({
        where: {
          itemId,
          OR: [{ isActive: true }, { id: { in: rows.map((row) => row.unitId) } }],
        },
        include: { unit: { select: { id: true, code: true, nameAr: true, nameEn: true } } },
      }),
    ]);
    const retailId = lists.find((list) => list.code === 'RETAIL')?.id.toString() ?? '';
    const units = [
      {
        unitId: item.baseUnitId,
        factorToBase: new Decimal(1),
        unit: await db.unit.findFirstOrThrow({
          where: { tenantId, id: item.baseUnitId },
          select: { id: true, code: true, nameAr: true, nameEn: true },
        }),
      },
      ...itemUnits.map((itemUnit) => ({
        unitId: itemUnit.unitId,
        factorToBase: itemUnit.factorToBase,
        unit: itemUnit.unit,
      })),
    ];
    return {
      baseUnitId: item.baseUnitId.toString(),
      salePrice: item.salePrice?.toString() ?? null,
      lists: lists.map((list) => ({
        id: list.id.toString(),
        code: list.code,
        nameAr: list.nameAr,
        nameEn: list.nameEn,
        isActive: list.isActive,
      })),
      units: units.map((unit) => ({
        unitId: unit.unitId.toString(),
        factorToBase: unit.factorToBase.toString(),
        unit: { ...unit.unit, id: unit.unit.id.toString() },
      })),
      items: rows.map((row) => ({
        priceListId: row.priceListId.toString(),
        unitId: row.unitId.toString(),
        price: row.price.toString(),
      })),
      resolved: lists.flatMap((list) =>
        units.map((unit) => ({
          priceListId: list.id.toString(),
          unitId: unit.unitId.toString(),
          ...resolvePrice({
            priceListId: list.id.toString(),
            retailPriceListId: retailId,
            unitId: unit.unitId.toString(),
            baseUnitId: item.baseUnitId.toString(),
            factorToBase: unit.factorToBase.toString(),
            salePrice: item.salePrice?.toString() ?? null,
            storedPrices: rows.map((row) => ({
              priceListId: row.priceListId.toString(),
              unitId: row.unitId.toString(),
              price: row.price.toString(),
            })),
          }),
        })),
      ),
    };
  }

  async updateItemPrices(itemId: bigint, dto: UpdateItemPricesDto) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const userId = this.support.userId() ?? null;
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM items WHERE tenant_id = ${tenantId} AND id = ${itemId} FOR UPDATE
      `;
      const item = await tx.item.findFirst({ where: { id: itemId, companyId } });
      if (!item) throw DomainError.notFound('Item', itemId.toString());
      const [lists, units, existing] = await Promise.all([
        tx.priceList.findMany({ where: { companyId } }),
        tx.itemUnit.findMany({
          where: { itemId, isActive: true },
          select: { unitId: true },
        }),
        tx.itemPrice.findMany({ where: { itemId, companyId } }),
      ]);
      const listById = new Map(lists.map((list) => [list.id.toString(), list]));
      const retailId = lists.find((list) => list.code === 'RETAIL')?.id;
      const validUnits = new Set([item.baseUnitId.toString(), ...units.map((unit) => unit.unitId.toString())]);
      const existingByKey = new Map(existing.map((row) => [`${row.priceListId}:${row.unitId}`, row]));
      const requested = new Map<string, { priceListId: bigint; unitId: bigint; price: Decimal | null }>();
      for (const input of dto.prices) {
        const priceListId = BigInt(input.priceListId);
        const unitId = BigInt(input.unitId);
        const key = `${priceListId}:${unitId}`;
        if (requested.has(key)) {
          throw new DomainError(ErrorCode.VALIDATION, 'Duplicate price list and unit row', { field: 'prices' });
        }
        const list = listById.get(input.priceListId);
        if (!list) throw new DomainError(ErrorCode.VALIDATION, 'Price list is not in this company', { field: 'priceListId' });
        if (!validUnits.has(input.unitId)) {
          throw new DomainError(ErrorCode.VALIDATION, 'Unit is not an active unit of this item', { field: 'unitId' });
        }
        if (retailId === priceListId && item.baseUnitId === unitId) {
          throw new DomainError(ErrorCode.VALIDATION, 'RETAIL base price is stored on the item', { field: 'prices' });
        }
        const current = existingByKey.get(key);
        const price = input.price == null ? null : round3(input.price);
        const unchanged = current !== undefined && price !== null && current.price.equals(price);
        if (!list.isActive && !unchanged) {
          throw new DomainError(ErrorCode.VALIDATION, 'Inactive price lists allow unchanged rows only', { field: 'priceListId' });
        }
        requested.set(key, { priceListId, unitId, price });
      }

      const deleteIds: bigint[] = [];
      const before: { priceListId: string; unitId: string; price: string }[] = [];
      const after: { priceListId: string; unitId: string; price: string | null }[] = [];
      for (const row of existing) {
        const key = `${row.priceListId}:${row.unitId}`;
        const next = requested.get(key);
        const list = listById.get(row.priceListId.toString());
        if (!next || next.price === null) {
          if (list && !list.isActive) {
            throw new DomainError(ErrorCode.VALIDATION, 'Inactive price lists allow unchanged rows only', { field: 'priceListId' });
          }
          deleteIds.push(row.id);
          before.push({ priceListId: row.priceListId.toString(), unitId: row.unitId.toString(), price: row.price.toString() });
          after.push({ priceListId: row.priceListId.toString(), unitId: row.unitId.toString(), price: null });
        }
      }
      if (deleteIds.length > 0) await tx.itemPrice.deleteMany({ where: { id: { in: deleteIds } } });
      for (const [key, next] of requested) {
        if (next.price === null) continue;
        const current = existingByKey.get(key);
        if (current?.price.equals(next.price)) continue;
        if (current) {
          await tx.itemPrice.update({ where: { id: current.id }, data: { price: next.price, updatedBy: userId } });
          before.push({ priceListId: current.priceListId.toString(), unitId: current.unitId.toString(), price: current.price.toString() });
        } else {
          await tx.itemPrice.create({
            data: { tenantId, companyId, itemId, priceListId: next.priceListId, unitId: next.unitId, price: next.price, updatedBy: userId },
          });
        }
        after.push({ priceListId: next.priceListId.toString(), unitId: next.unitId.toString(), price: next.price.toString() });
      }
      return { before, after };
    });
    if (result.before.length > 0 || result.after.length > 0) {
      await this.audit.log({
        action: 'item.prices.update',
        entityType: 'item',
        entityId: itemId,
        before: result.before,
        after: result.after,
      });
    }
    return this.itemPrices(itemId);
  }

  async resolvedItemPrices(priceListId: bigint, itemIdTexts: string) {
    const itemIdValues = [...new Set(itemIdTexts.split(',').map((value) => value.trim()))];
    if (itemIdValues.length === 0 || itemIdValues.length > 200 || itemIdValues.some((value) => !/^\d+$/.test(value))) {
      throw new DomainError(ErrorCode.VALIDATION, 'itemIds must contain 1 to 200 positive integer ids', { field: 'itemIds' });
    }
    const itemIds = itemIdValues.map(BigInt);
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const selectedList = await db.priceList.findFirst({ where: { id: priceListId, companyId } });
    if (!selectedList) throw DomainError.notFound('PriceList', priceListId.toString());
    if (!selectedList.isActive) {
      throw new DomainError(ErrorCode.VALIDATION, 'Price list is inactive', { field: 'priceListId' });
    }
    const retailList = await db.priceList.findFirst({ where: { companyId, code: 'RETAIL' } });
    if (!retailList) throw new DomainError(ErrorCode.INTERNAL, 'RETAIL price list is missing');
    const [items, itemUnits, prices] = await Promise.all([
      db.item.findMany({
        where: { companyId, id: { in: itemIds } },
        select: { id: true, baseUnitId: true, salePrice: true },
      }),
      db.itemUnit.findMany({
        where: { itemId: { in: itemIds }, isActive: true },
        select: { id: true, itemId: true, unitId: true, factorToBase: true },
      }),
      db.itemPrice.findMany({
        where: { companyId, itemId: { in: itemIds }, priceListId: { in: [selectedList.id, retailList.id] } },
        select: { itemId: true, priceListId: true, unitId: true, price: true },
      }),
    ]);
    const unitsByItem = new Map<string, { unitId: string; itemUnitId: string; factorToBase: string }[]>();
    for (const itemUnit of itemUnits) {
      const key = itemUnit.itemId.toString();
      const rows = unitsByItem.get(key) ?? [];
      rows.push({
        unitId: itemUnit.unitId.toString(),
        itemUnitId: itemUnit.id.toString(),
        factorToBase: itemUnit.factorToBase.toString(),
      });
      unitsByItem.set(key, rows);
    }
    const pricesByItem = new Map<string, StoredPrice[]>();
    for (const row of prices) {
      const key = row.itemId.toString();
      const rows = pricesByItem.get(key) ?? [];
      rows.push({
        priceListId: row.priceListId.toString(),
        unitId: row.unitId.toString(),
        price: row.price.toString(),
      });
      pricesByItem.set(key, rows);
    }
    return items.map((item) => {
      const itemId = item.id.toString();
      const units = [
        { unitId: item.baseUnitId.toString(), itemUnitId: null, factorToBase: '1' },
        ...(unitsByItem.get(itemId) ?? []),
      ];
      return {
        itemId,
        units: units.map((unit) => ({
          unitId: unit.unitId,
          itemUnitId: unit.itemUnitId,
          ...resolvePrice({
            priceListId: selectedList.id.toString(),
            retailPriceListId: retailList.id.toString(),
            unitId: unit.unitId,
            baseUnitId: item.baseUnitId.toString(),
            factorToBase: unit.factorToBase,
            salePrice: item.salePrice?.toString() ?? null,
            storedPrices: pricesByItem.get(itemId) ?? [],
          }),
        })),
      };
    });
  }

  async validateDocumentPriceList(
    tenantId: bigint,
    companyId: bigint,
    selectedId: string | null | undefined,
    existingId: bigint | null,
    db: PriceDb & Pick<Prisma.TransactionClient, 'priceList'>,
  ): Promise<bigint | null | undefined> {
    if (selectedId === undefined) return undefined;
    if (selectedId === null) return null;
    const id = BigInt(selectedId);
    await this.ensureSystemLists(db, tenantId, companyId);
    const list = await db.priceList.findFirst({ where: { id, companyId } });
    if (!list) throw DomainError.notFound('PriceList', selectedId);
    if (id !== existingId && !list.isActive) {
      throw new DomainError(ErrorCode.VALIDATION, 'Price list must be active when changed', { field: 'priceListId' });
    }
    return id;
  }

  async validatePartyDefaultPriceList(
    tenantId: bigint,
    companyId: bigint,
    selectedId: string | null,
    existingId: bigint | null,
    partyType: string,
    db: PriceDb,
  ): Promise<bigint | null> {
    if (selectedId === null) return null;
    if (partyType === 'SUPPLIER') {
      throw new DomainError(
        ErrorCode.VALIDATION,
        'Only customers can have a default sales price list',
        { field: 'defaultPriceListId' },
      );
    }
    const id = BigInt(selectedId);
    await this.ensureSystemLists(db, tenantId, companyId);
    const list = await db.priceList.findFirst({ where: { id, companyId } });
    if (!list) throw DomainError.notFound('PriceList', selectedId);
    if (id !== existingId && !list.isActive) {
      throw new DomainError(
        ErrorCode.VALIDATION,
        'Default price list must be active when changed',
        { field: 'defaultPriceListId' },
      );
    }
    return id;
  }

  async report(query: PriceListsReportQueryDto) {
    const { tenantId, db } = this.support.tenant();
    const companyId = await this.support.companyId(db);
    await this.ensureSystemLists(db, tenantId, companyId);
    const selectedIds = query.priceListIds?.split(',').map((id) => BigInt(id));
    const allLists = await db.priceList.findMany({
      where: { companyId },
      orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
    });
    const lists = selectedIds ? allLists.filter((list) => selectedIds.includes(list.id)) : allLists;
    const retailList = allLists.find((list) => list.code === 'RETAIL');
    const priceListIds = [...new Set([...lists.map((list) => list.id), ...(retailList ? [retailList.id] : [])])];
    const exportLimit =
      query.format === 'pdf' ? EXPORT_LIMITS.pdf : query.format === 'xlsx' ? EXPORT_LIMITS.xlsx : undefined;
    const window = exportLimit ? { page: 1, pageSize: exportLimit + 1 } : pageWindow(query);
    const where: Prisma.ItemWhereInput = {
      companyId,
      ...(query.includeInactiveItems ? {} : { isActive: true }),
      ...(query.itemGroupId ? { itemGroupId: BigInt(query.itemGroupId) } : {}),
      ...(query.search
        ? {
            OR: [
              { code: { contains: query.search } },
              { nameAr: { contains: query.search } },
              { nameEn: { contains: query.search } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      db.item.count({ where }),
      db.item.findMany({
        where,
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        skip: (window.page - 1) * window.pageSize,
        take: window.pageSize,
        include: {
          baseUnit: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          itemGroup: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          itemPrices: {
            where: { priceListId: { in: priceListIds } },
            select: { priceListId: true, unitId: true, price: true },
          },
          units: {
            where: { isActive: true },
            include: { unit: { select: { id: true, code: true, nameAr: true, nameEn: true } } },
          },
        },
      }),
    ]);
    const toPrices = (item: (typeof items)[number], unitId: bigint, factorToBase: string) =>
      lists.map((list) => ({
        priceListId: list.id.toString(),
        code: list.code,
        nameAr: list.nameAr,
        nameEn: list.nameEn,
        ...resolvePrice({
          priceListId: list.id.toString(),
          retailPriceListId: retailList?.id.toString() ?? '',
          unitId: unitId.toString(),
          baseUnitId: item.baseUnitId.toString(),
          factorToBase,
          salePrice: item.salePrice?.toString() ?? null,
          storedPrices: item.itemPrices.map((price) => ({
            priceListId: price.priceListId.toString(),
            unitId: price.unitId.toString(),
            price: price.price.toString(),
          })),
        }),
      }));
    return {
      items: items.map((item) => ({
        itemId: item.id.toString(),
        code: item.code,
        nameAr: item.nameAr,
        nameEn: item.nameEn,
        itemGroup: item.itemGroup,
        baseUnit: item.baseUnit,
        prices: toPrices(item, item.baseUnitId, '1'),
        ...(query.includeUnits
          ? {
          units: item.units.map((unit) => ({
                unitId: unit.unitId.toString(),
                code: unit.unit.code,
                nameAr: unit.unit.nameAr,
                nameEn: unit.unit.nameEn,
                prices: toPrices(item, unit.unitId, unit.factorToBase.toString()),
              })),
            }
          : {}),
      })),
      priceLists: lists,
      page: window.page,
      pageSize: window.pageSize,
      total,
    };
  }
}
