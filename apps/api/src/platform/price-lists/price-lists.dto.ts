import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/paging/page-query.dto.js';

const ID = /^\d+$/;
const MONEY = /^\d{1,15}(\.\d{1,3})?$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const queryBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';

export class CreatePriceListDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(191)
  nameAr!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(191)
  nameEn?: string;
}

export class UpdatePriceListDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(191)
  nameAr?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(191)
  nameEn?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ItemPriceInputDto {
  @IsString()
  @Matches(ID)
  priceListId!: string;

  @IsString()
  @Matches(ID)
  unitId!: string;

  @IsOptional()
  @IsString()
  @Matches(MONEY)
  price?: string | null;
}

export class UpdateItemPricesDto {
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ItemPriceInputDto)
  prices!: ItemPriceInputDto[];
}

export class ResolvePriceListQueryDto {
  @ApiPropertyOptional({ description: 'Comma-separated item ids (maximum 200)' })
  @IsString()
  @MaxLength(4096)
  itemIds!: string;
}

export class SalesPriceHintLineDto {
  @IsString()
  @Matches(ID)
  itemId!: string;

  @IsOptional()
  @IsString()
  @Matches(ID)
  itemUnitId?: string;
}

export class SalesPriceHintsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SalesPriceHintLineDto)
  lines!: SalesPriceHintLineDto[];

  @IsOptional()
  @IsString()
  @Matches(ID)
  customerId?: string;
}

export class PriceListsReportQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(['json', 'pdf', 'xlsx'])
  format?: 'json' | 'pdf' | 'xlsx';

  @IsOptional()
  @IsIn(['ar', 'en'])
  lang?: 'ar' | 'en';

  @IsOptional()
  @IsString()
  @Matches(/^\d+(,\d+)*$/)
  @MaxLength(4096)
  priceListIds?: string;

  @IsOptional()
  @IsString()
  @Matches(ID)
  itemGroupId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeInactiveItems?: boolean;

  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeUnits?: boolean;
}
