import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, RequiresModule } from '../../common/decorators/auth.decorators.js';
import { ApiFileResponse, ApiPagedResponse, DeletedDto } from '../../common/openapi/responses.js';
import { PERMISSIONS } from '../../common/permissions/permissions.js';
import { RequiresIdempotencyKey } from '../../common/idempotency/requires-idempotency-key.decorator.js';
import { ExportQueryDto } from '../printing/dto/export.dto.js';
import { PrintingService } from '../printing/printing.service.js';
import { purchaseInvoicePrint } from './purchases.print.js';
import { PurchaseInvoicesService } from './purchase-invoices.service.js';
import { PurchaseReturnsService } from './purchase-returns.service.js';
import { ParseIdPipe } from '../../common/pipes/parse-id.pipe.js';
import {
  BillPurchaseOrderDto,
  CreatePurchaseInvoiceDto,
  CreatePurchaseReturnDto,
  ListPurchaseInvoicesQueryDto,
  ListPurchaseReturnsQueryDto,
  PurchasePriceHintsRequestDto,
} from './dto/purchases.dto.js';
import {
  PurchaseInvoiceDetailDto,
  PurchaseInvoiceListItemDto,
  PurchaseOrderBillableDto,
  PurchasePriceHintsResponseDto,
  PurchaseReturnDetailDto,
  PurchaseReturnListItemDto,
} from './dto/purchases-response.dto.js';

@ApiTags('purchases')
@Controller()
@RequiresModule('TRADE')
export class PurchasesController {
  constructor(
    private readonly invoices: PurchaseInvoicesService,
    private readonly returns: PurchaseReturnsService,
    private readonly printing: PrintingService,
  ) {}

  // ---------------------------------------------------- purchase invoices

  /** Numbered page `{ items, page, pageSize, total }` (ADR-022), the caller's branches only. */
  @Get('purchase-invoices')
  @RequiresModule(null)
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiPagedResponse(PurchaseInvoiceListItemDto)
  listInvoices(@Query() q: ListPurchaseInvoicesQueryDto) {
    return this.invoices.list(q);
  }

  @Post('purchases/price-hints')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: PurchasePriceHintsResponseDto })
  priceHints(@Body() dto: PurchasePriceHintsRequestDto) {
    return this.invoices.priceHints(dto);
  }

  @Get('purchase-invoices/:id')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: PurchaseInvoiceDetailDto })
  getInvoice(@Param('id') id: string) {
    return this.invoices.get(BigInt(id));
  }

  @Get('purchase-invoices/:id/pdf')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiFileResponse(['application/pdf'])
  async invoicePdf(@Param('id') id: string, @Query() q: ExportQueryDto) {
    const lang = q.lang ?? 'ar';
    return this.printing.exportDocument(purchaseInvoicePrint(await this.invoices.get(BigInt(id)), lang), lang);
  }

  @Post('purchase-invoices')
  @RequirePermission(PERMISSIONS.PURCHASE_MANAGE)
  @ApiCreatedResponse({ type: PurchaseInvoiceDetailDto })
  createInvoice(@Body() dto: CreatePurchaseInvoiceDto) {
    return this.invoices.create(dto);
  }

  @Put('purchase-invoices/:id')
  @RequirePermission(PERMISSIONS.PURCHASE_MANAGE)
  @ApiOkResponse({ type: PurchaseInvoiceDetailDto })
  updateInvoice(@Param('id') id: string, @Body() dto: CreatePurchaseInvoiceDto) {
    return this.invoices.update(BigInt(id), dto);
  }

  @Delete('purchase-invoices/:id')
  @RequirePermission(PERMISSIONS.PURCHASE_MANAGE)
  @ApiOkResponse({ type: DeletedDto })
  deleteInvoice(@Param('id') id: string) {
    return this.invoices.deleteDraft(BigInt(id));
  }

  @Post('purchase-invoices/:id/post')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.PURCHASE_POST)
  @ApiCreatedResponse({ type: PurchaseInvoiceDetailDto })
  postInvoice(@Param('id') id: string) {
    return this.invoices.post(BigInt(id));
  }

  /**
   * ADR-026 §2: approves a draft's price above its purchase order (purchase.approve,
   * not its creator or last editor; an owner always). An edit clears it.
   */
  @Post('purchase-invoices/:id/approve-price')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.PURCHASE_APPROVE)
  @ApiCreatedResponse({ type: PurchaseInvoiceDetailDto })
  approvePrice(@Param('id', ParseIdPipe) id: string) {
    return this.invoices.approvePrice(BigInt(id));
  }

  // ------------------------------------ billing an order's receipts (ADR-026 §7)

  /** The order's posted GRN lines, what is billed of them and the prices to bill them at. */
  @Get('purchase-orders/:id/billable')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: PurchaseOrderBillableDto })
  billable(@Param('id', ParseIdPipe) id: string) {
    return this.invoices.billable(BigInt(id));
  }

  /** A draft purchase invoice from the order's posted receipts. */
  @Post('purchase-orders/:id/bill')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.PURCHASE_MANAGE)
  @ApiCreatedResponse({ type: PurchaseInvoiceDetailDto })
  bill(@Param('id', ParseIdPipe) id: string, @Body() dto: BillPurchaseOrderDto) {
    return this.invoices.bill(BigInt(id), dto);
  }

  // ------------------------------------------------------ purchase returns

  /** Numbered page `{ items, page, pageSize, total }` (ADR-022), the caller's branches only. */
  @Get('purchase-returns')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiPagedResponse(PurchaseReturnListItemDto)
  listReturns(@Query() q: ListPurchaseReturnsQueryDto) {
    return this.returns.list(q);
  }

  @Get('purchase-returns/:id')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: PurchaseReturnDetailDto })
  getReturn(@Param('id') id: string) {
    return this.returns.get(BigInt(id));
  }

  @Post('purchase-returns')
  @RequirePermission(PERMISSIONS.PURCHASE_RETURN)
  @ApiCreatedResponse({ type: PurchaseReturnDetailDto })
  createReturn(@Body() dto: CreatePurchaseReturnDto) {
    return this.returns.create(dto);
  }

  @Put('purchase-returns/:id')
  @RequirePermission(PERMISSIONS.PURCHASE_RETURN)
  @ApiOkResponse({ type: PurchaseReturnDetailDto })
  updateReturn(@Param('id', ParseIdPipe) id: string, @Body() dto: CreatePurchaseReturnDto) {
    return this.returns.update(BigInt(id), dto);
  }

  @Delete('purchase-returns/:id')
  @RequirePermission(PERMISSIONS.PURCHASE_RETURN)
  @ApiOkResponse({ type: DeletedDto })
  deleteReturn(@Param('id') id: string) {
    return this.returns.deleteDraft(BigInt(id));
  }

  @Post('purchase-returns/:id/post')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.PURCHASE_RETURN)
  @ApiCreatedResponse({ type: PurchaseReturnDetailDto })
  postReturn(@Param('id') id: string) {
    return this.returns.post(BigInt(id));
  }
}
