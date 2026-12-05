import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, RequiresModule } from '../../common/decorators/auth.decorators.js';
import { ParseIdPipe } from '../../common/pipes/parse-id.pipe.js';
import { PERMISSIONS } from '../../common/permissions/permissions.js';
import { PriceListsService } from '../shared/price-lists.service.js';
import { PriceListRow } from '../../common/openapi/prisma-models.js';
import {
  ItemPricesResponseDto,
  PriceListListItemDto,
  ResolvedPriceListItemDto,
} from './price-lists-response.dto.js';
import {
  CreatePriceListDto,
  ResolvePriceListQueryDto,
  UpdateItemPricesDto,
  UpdatePriceListDto,
} from './price-lists.dto.js';

@ApiTags('price-lists')
@Controller()
@RequiresModule('TRADE')
export class PriceListsController {
  constructor(private readonly priceLists: PriceListsService) {}

  @Get('price-lists')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: PriceListListItemDto, isArray: true })
  list() {
    return this.priceLists.list();
  }

  @Post('price-lists')
  @RequirePermission(PERMISSIONS.PRICE_MANAGE)
  @ApiCreatedResponse({ type: PriceListRow })
  create(@Body() dto: CreatePriceListDto) {
    return this.priceLists.create(dto);
  }

  @Put('price-lists/:id')
  @RequirePermission(PERMISSIONS.PRICE_MANAGE)
  @ApiOkResponse({ type: PriceListRow })
  update(@Param('id', ParseIdPipe) id: string, @Body() dto: UpdatePriceListDto) {
    return this.priceLists.update(BigInt(id), dto);
  }

  @Get('items/:id/prices')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: ItemPricesResponseDto })
  itemPrices(@Param('id', ParseIdPipe) id: string) {
    return this.priceLists.itemPrices(BigInt(id));
  }

  @Put('items/:id/prices')
  @RequirePermission(PERMISSIONS.PRICE_MANAGE)
  @ApiOkResponse({ type: ItemPricesResponseDto })
  updateItemPrices(@Param('id', ParseIdPipe) id: string, @Body() dto: UpdateItemPricesDto) {
    return this.priceLists.updateItemPrices(BigInt(id), dto);
  }

  @Get('price-lists/:id/item-prices')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: ResolvedPriceListItemDto, isArray: true })
  resolveItemPrices(
    @Param('id', ParseIdPipe) id: string,
    @Query() query: ResolvePriceListQueryDto,
  ) {
    return this.priceLists.resolvedItemPrices(BigInt(id), query.itemIds);
  }

}
