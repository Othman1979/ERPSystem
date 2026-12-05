import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { PageQueryDto, SortParam, sortValues } from '../../../common/paging/page-query.dto.js';

const PARTY_TYPES = ['CUSTOMER', 'SUPPLIER', 'BOTH'] as const;

/** An empty filter value (`?partyType=`) counts as "not given", as in the other lists. */
const blankToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
const MONEY = /^\d+(\.\d{1,3})?$/;
const TAX_TREATMENTS = ['STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT'] as const;
const SUPPLIER_TAX_TREATMENTS = ['STANDARD', 'ZERO_RATED', 'EXEMPT'] as const;

export class CreatePartyDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(191)
  nameAr!: string;

  @IsOptional()
  @IsString()
  @MaxLength(191)
  nameEn?: string;

  @IsIn(PARTY_TYPES)
  partyType!: (typeof PARTY_TYPES)[number];

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  defaultPriceListId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  taxNumber?: string;

  @IsOptional()
  @IsIn(TAX_TREATMENTS)
  taxTreatment?: (typeof TAX_TREATMENTS)[number];

  @IsOptional()
  @IsIn(SUPPLIER_TAX_TREATMENTS)
  supplierTaxTreatment?: (typeof SUPPLIER_TAX_TREATMENTS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxExemptionRef?: string;

  @IsOptional()
  @IsDateString()
  taxExemptionExpiresAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  nationalId?: string;

  /** JoFotara buyer scheme for nationalId (0005 §5): NIN Jordanian, PN non-Jordanian. */
  @IsOptional()
  @IsIn(['NIN', 'PN'])
  nationalIdKind?: 'NIN' | 'PN';

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @Matches(MONEY)
  creditLimit?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  /** Null clears it (no terms). */
  paymentTermsDays?: number | null;

  @IsOptional()
  @IsBoolean()
  isCashCustomer?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePartyDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  code?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(191)
  nameAr?: string;

  @IsOptional()
  @IsString()
  @MaxLength(191)
  /** Null clears it. */
  nameEn?: string | null;

  @IsOptional()
  @IsIn(PARTY_TYPES)
  partyType?: (typeof PARTY_TYPES)[number];

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  defaultPriceListId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  /** Null clears it. */
  taxNumber?: string | null;

  @IsOptional()
  @IsIn(TAX_TREATMENTS)
  taxTreatment?: (typeof TAX_TREATMENTS)[number];

  @IsOptional()
  @IsIn(SUPPLIER_TAX_TREATMENTS)
  supplierTaxTreatment?: (typeof SUPPLIER_TAX_TREATMENTS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  /** Null clears it. */
  taxExemptionRef?: string | null;

  @IsOptional()
  @IsDateString()
  /** Null clears it. */
  taxExemptionExpiresAt?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  /** Null clears it. */
  nationalId?: string | null;

  /** JoFotara buyer scheme for nationalId (0005 §5): NIN Jordanian, PN non-Jordanian. */
  @IsOptional()
  @IsIn(['NIN', 'PN'])
  nationalIdKind?: 'NIN' | 'PN';

  @IsOptional()
  @IsString()
  @MaxLength(50)
  /** Null clears it. */
  phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  /** Null clears it. */
  address?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  /** Null clears it. */
  city?: string | null;

  @IsOptional()
  @Matches(MONEY)
  /** Null clears it (no limit). */
  creditLimit?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3650)
  /** Null clears it (no terms). */
  paymentTermsDays?: number | null;

  @IsOptional()
  @IsBoolean()
  isCashCustomer?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export const PARTY_SORT_KEYS = ['code', 'nameAr'] as const;
export const PARTY_SORTS = sortValues(PARTY_SORT_KEYS);

/**
 * GET /parties (ADR-022 §2): a numbered page of the company's parties, by code
 * unless `sort` says otherwise. Master data: not narrowed by branch.
 * `q` matches the code, the Arabic and English names, phone and tax number.
 */
export class ListPartiesQueryDto extends PageQueryDto {
  @SortParam(PARTY_SORTS, 'code')
  sort?: (typeof PARTY_SORTS)[number];

  /** Customer/supplier selections include BOTH; `BOTH` selects only BOTH parties. */
  @ApiPropertyOptional({ enum: PARTY_TYPES })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(PARTY_TYPES)
  partyType?: (typeof PARTY_TYPES)[number];

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(['true', 'false'])
  isActive?: 'true' | 'false';
}
