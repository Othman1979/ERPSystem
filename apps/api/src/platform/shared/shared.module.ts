import { Module } from '@nestjs/common';
import { CodeSequenceService } from './code-sequence.service.js';
import { DocumentSupportService } from './document-support.service.js';

@Module({
  providers: [DocumentSupportService, CodeSequenceService],
  exports: [DocumentSupportService, CodeSequenceService],
})
export class SharedModule {}
