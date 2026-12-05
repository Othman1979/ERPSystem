import { ApiProperty } from '@nestjs/swagger';
import { CODE_SEQUENCE_PREFIXES, type CodeSequenceEntityType } from '../chart-template.js';

export class CodeSequenceDto {
  @ApiProperty({ enum: Object.keys(CODE_SEQUENCE_PREFIXES) })
  entityType!: CodeSequenceEntityType;

  @ApiProperty()
  prefix!: string;

  @ApiProperty()
  nextNumber!: number;

  @ApiProperty()
  padding!: number;

  @ApiProperty()
  preview!: string;

  @ApiProperty()
  highestUsed!: number;
}
