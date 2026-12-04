import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

export class UpdateCodeSequenceDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 20, example: 'CUS-' })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  @Matches(/^\S+$/)
  prefix?: string;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 2_147_483_647 })
  @ValidateIf((_dto, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  nextNumber?: number;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10 })
  @ValidateIf((_dto, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  padding?: number;
}

export class UpdateDocumentSequenceDto extends UpdateCodeSequenceDto {}
