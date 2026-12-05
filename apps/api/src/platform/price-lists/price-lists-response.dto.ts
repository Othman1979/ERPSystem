import { ApiProperty } from '@nestjs/swagger';
import { PriceListRow } from '../../common/openapi/prisma-models.js';

export class PriceListUsageCountDto {
  @ApiProperty({ type: 'integer' })
  pricedItems!: number;

  @ApiProperty({ type: 'integer' })
  documents!: number;

  @ApiProperty({ type: 'integer' })
  parties!: number;
}

export class PriceListListItemDto extends PriceListRow {
  @ApiProperty({ type: () => PriceListUsageCountDto })
  usageCount!: PriceListUsageCountDto;
}

export class PriceListRefDto {
  @ApiProperty({ type: 'string' })
  id!: string;

  @ApiProperty({ type: 'string' })
  code!: string;

  @ApiProperty({ type: 'string' })
  nameAr!: string;

  @ApiProperty({ type: 'string', nullable: true })
  nameEn!: string | null;

  @ApiProperty({ type: 'boolean' })
  isActive!: boolean;
}

export class PriceListUnitRefDto {
  @ApiProperty({ type: 'string' })
  unitId!: string;

  @ApiProperty({ type: 'string', format: 'decimal' })
  factorToBase!: string;

  @ApiProperty({ type: 'object', properties: {
    id: { type: 'string' }, code: { type: 'string' }, nameAr: { type: 'string' }, nameEn: { type: 'string', nullable: true },
  } })
  unit!: { id: string; code: string; nameAr: string; nameEn: string | null };
}

export class ItemPriceRowDto {
  @ApiProperty({ type: 'string' })
  priceListId!: string;

  @ApiProperty({ type: 'string' })
  unitId!: string;

  @ApiProperty({ type: 'string', format: 'decimal' })
  price!: string;
}

export class ResolvedPriceDto {
  @ApiProperty({ type: 'string' })
  priceListId!: string;

  @ApiProperty({ type: 'string' })
  unitId!: string;

  @ApiProperty({ type: 'string', format: 'decimal', nullable: true })
  price!: string | null;

  @ApiProperty({ enum: ['LIST', 'COMPUTED', 'RETAIL', null], nullable: true })
  source!: 'LIST' | 'COMPUTED' | 'RETAIL' | null;
}

export class ItemPricesResponseDto {
  @ApiProperty({ type: 'string' })
  baseUnitId!: string;

  @ApiProperty({ type: 'string', format: 'decimal', nullable: true })
  salePrice!: string | null;

  @ApiProperty({ type: () => PriceListRefDto, isArray: true })
  lists!: PriceListRefDto[];

  @ApiProperty({ type: () => PriceListUnitRefDto, isArray: true })
  units!: PriceListUnitRefDto[];

  @ApiProperty({ type: () => ItemPriceRowDto, isArray: true })
  items!: ItemPriceRowDto[];

  @ApiProperty({ type: () => ResolvedPriceDto, isArray: true })
  resolved!: ResolvedPriceDto[];
}

export class ResolvedPriceListUnitDto {
  @ApiProperty({ type: 'string' })
  unitId!: string;

  @ApiProperty({ type: 'string', nullable: true })
  itemUnitId!: string | null;

  @ApiProperty({ type: 'string', format: 'decimal', nullable: true })
  price!: string | null;

  @ApiProperty({ enum: ['LIST', 'COMPUTED', 'RETAIL', null], nullable: true })
  source!: 'LIST' | 'COMPUTED' | 'RETAIL' | null;
}

export class ResolvedPriceListItemDto {
  @ApiProperty({ type: 'string' })
  itemId!: string;

  @ApiProperty({ type: () => ResolvedPriceListUnitDto, isArray: true })
  units!: ResolvedPriceListUnitDto[];
}

export class SalesPriceHintHistoryDto {
  @ApiProperty({ type: 'string', format: 'decimal' })
  unitPrice!: string;

  @ApiProperty({ type: 'string', format: 'decimal' })
  unitPriceInclTax!: string;

  @ApiProperty({ type: 'string', format: 'date' })
  invoiceDate!: string;

  @ApiProperty({ type: 'string', nullable: true })
  invoiceNo!: string | null;

  @ApiProperty({
    type: 'object',
    properties: {
      code: { type: 'string' },
      nameAr: { type: 'string' },
      nameEn: { type: 'string', nullable: true },
    },
  })
  customer!: { code: string; nameAr: string; nameEn: string | null };
}

export class SalesPriceHintLineResponseDto {
  @ApiProperty({ type: 'string' })
  itemId!: string;

  @ApiProperty({ type: 'string', nullable: true })
  itemUnitId!: string | null;

  @ApiProperty({ type: () => SalesPriceHintHistoryDto, nullable: true })
  lastSale!: SalesPriceHintHistoryDto | null;

  @ApiProperty({ type: () => SalesPriceHintHistoryDto, nullable: true })
  lastSaleToCustomer!: SalesPriceHintHistoryDto | null;
}

export class SalesPriceHintsResponseDto {
  @ApiProperty({ type: () => SalesPriceHintLineResponseDto, isArray: true })
  lines!: SalesPriceHintLineResponseDto[];
}

export class PriceListsReportPriceDto {
  @ApiProperty({ type: 'string' })
  priceListId!: string;

  @ApiProperty({ type: 'string' })
  code!: string;

  @ApiProperty({ type: 'string' })
  nameAr!: string;

  @ApiProperty({ type: 'string', nullable: true })
  nameEn!: string | null;

  @ApiProperty({ type: 'string', format: 'decimal', nullable: true })
  price!: string | null;

  @ApiProperty({ enum: ['LIST', 'COMPUTED', 'RETAIL', null], nullable: true })
  source!: 'LIST' | 'COMPUTED' | 'RETAIL' | null;
}

export class PriceListsReportEntityRefDto {
  @ApiProperty({ type: 'string' })
  id!: string;

  @ApiProperty({ type: 'string' })
  code!: string;

  @ApiProperty({ type: 'string' })
  nameAr!: string;

  @ApiProperty({ type: 'string', nullable: true })
  nameEn!: string | null;
}

export class PriceListsReportUnitDto {
  @ApiProperty({ type: 'string' })
  unitId!: string;

  @ApiProperty({ type: 'string' })
  code!: string;

  @ApiProperty({ type: 'string' })
  nameAr!: string;

  @ApiProperty({ type: 'string', nullable: true })
  nameEn!: string | null;

  @ApiProperty({ type: () => PriceListsReportPriceDto, isArray: true })
  prices!: PriceListsReportPriceDto[];
}

export class PriceListsReportItemDto {
  @ApiProperty({ type: 'string' })
  itemId!: string;

  @ApiProperty({ type: 'string' })
  code!: string;

  @ApiProperty({ type: 'string' })
  nameAr!: string;

  @ApiProperty({ type: 'string', nullable: true })
  nameEn!: string | null;

  @ApiProperty({ type: () => PriceListsReportEntityRefDto, nullable: true })
  itemGroup!: PriceListsReportEntityRefDto | null;

  @ApiProperty({ type: () => PriceListsReportEntityRefDto })
  baseUnit!: PriceListsReportEntityRefDto;

  @ApiProperty({ type: () => PriceListsReportPriceDto, isArray: true })
  prices!: PriceListsReportPriceDto[];

  @ApiProperty({ type: () => PriceListsReportUnitDto, isArray: true, required: false })
  units?: PriceListsReportUnitDto[];
}

export class PriceListsReportResponseDto {
  @ApiProperty({ type: () => PriceListsReportItemDto, isArray: true })
  items!: PriceListsReportItemDto[];

  @ApiProperty({ type: () => PriceListRow, isArray: true })
  priceLists!: PriceListRow[];

  @ApiProperty({ type: 'integer' })
  page!: number;

  @ApiProperty({ type: 'integer' })
  pageSize!: number;

  @ApiProperty({ type: 'integer' })
  total!: number;
}
