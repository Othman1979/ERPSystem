import { Module } from '@nestjs/common';
import { CodeSequenceService } from './code-sequence.service.js';
import { DocumentSupportService } from './document-support.service.js';
import { PriceListsService } from './price-lists.service.js';

@Module({
  providers: [DocumentSupportService, CodeSequenceService, PriceListsService],
  exports: [DocumentSupportService, CodeSequenceService, PriceListsService],
})
export class SharedModule {}
