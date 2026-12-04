import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class UpdateCodeSequenceDto {
  @ApiProperty({ minLength: 1, maxLength: 20, example: 'CUS-' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  @Matches(/^\S+$/)
  prefix!: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 2_147_483_647 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  nextNumber!: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  padding!: number;
}

export class UpdateDocumentSequenceDto extends UpdateCodeSequenceDto {}
