import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module.js';
import { PriceListsController } from './price-lists.controller.js';

@Module({
  imports: [SharedModule],
  controllers: [PriceListsController],
})
export class PriceListsModule {}
