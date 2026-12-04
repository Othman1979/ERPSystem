import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../common/decorators/auth.decorators.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PERMISSIONS } from '../../common/permissions/permissions.js';
import { CODE_SEQUENCE_PREFIXES, type CodeSequenceEntityType } from './chart-template.js';
import { CodeSequenceDto } from './dto/code-sequences-response.dto.js';
import { UpdateCodeSequenceDto } from './dto/code-sequences.dto.js';
import { CodeSequenceService } from '../shared/code-sequence.service.js';

@ApiTags('code-sequences')
@Controller('code-sequences')
export class CodeSequencesController {
  constructor(private readonly codeSequences: CodeSequenceService) {}

  @Get()
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: CodeSequenceDto, isArray: true })
  list() {
    return this.codeSequences.list();
  }

  @Put(':entityType')
  @RequirePermission(PERMISSIONS.SETTINGS_MANAGE)
  @ApiParam({ name: 'entityType', enum: Object.keys(CODE_SEQUENCE_PREFIXES) })
  @ApiOkResponse({ type: CodeSequenceDto })
  update(@Param('entityType') entityType: string, @Body() dto: UpdateCodeSequenceDto) {
    if (!Object.hasOwn(CODE_SEQUENCE_PREFIXES, entityType)) {
      throw new DomainError(ErrorCode.VALIDATION, 'entityType is invalid', { field: 'entityType' });
    }
    return this.codeSequences.update(entityType as CodeSequenceEntityType, dto);
  }
}
