import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, RequiresModule } from '../../common/decorators/auth.decorators.js';
import { ApiFileResponse, ApiPagedResponse, DeletedDto } from '../../common/openapi/responses.js';
import { ParseIdPipe } from '../../common/pipes/parse-id.pipe.js';
import { PERMISSIONS } from '../../common/permissions/permissions.js';
import { RequiresIdempotencyKey } from '../../common/idempotency/requires-idempotency-key.decorator.js';
import { SalesInvoicesService } from './sales-invoices.service.js';
import { RecipePreviewDto } from './dto/recipe-response.dto.js';
import { SalesReturnsService } from './sales-returns.service.js';
import {
  CreateSalesInvoiceDto,
  CreateSalesReturnDto,
  ListSalesInvoicesQueryDto,
  ListSalesReturnsQueryDto,
  PreviewSalesInvoiceDto,
} from './dto/sales.dto.js';
import { ExportQueryDto } from '../printing/dto/export.dto.js';
import { PrintingService } from '../printing/printing.service.js';
import { SalesPriceHintsDto } from '../price-lists/price-lists.dto.js';
import { SalesPriceHintsResponseDto } from '../price-lists/price-lists-response.dto.js';
import { salesInvoicePrint, salesReturnPrint } from './sales.print.js';
import {
  SalesInvoiceDetailDto,
  SalesInvoiceListItemDto,
  SalesInvoicePreviewDto,
  SalesReturnDetailDto,
  SalesReturnListItemDto,
} from './dto/sales-response.dto.js';

@ApiTags('sales')
@Controller()
@RequiresModule('TRADE')
export class SalesController {
  constructor(
    private readonly invoices: SalesInvoicesService,
    private readonly returns: SalesReturnsService,
    private readonly printing: PrintingService,
  ) {}

  @Post('sales/price-hints')
  @HttpCode(200)
  @RequirePermission(PERMISSIONS.SALES_MANAGE)
  @ApiOkResponse({ type: SalesPriceHintsResponseDto })
  salesPriceHints(@Body() dto: SalesPriceHintsDto) {
    return this.invoices.priceHints(dto);
  }

  // ------------------------------------------------------- sales invoices

  /** Numbered page `{ items, page, pageSize, total }` (ADR-022), the caller's branches only. */
  @Get('sales-invoices')
  @RequiresModule(null)
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiPagedResponse(SalesInvoiceListItemDto)
  listInvoices(@Query() q: ListSalesInvoicesQueryDto) {
    return this.invoices.list(q);
  }

  @Post('sales-invoices/preview')
  @HttpCode(200)
  @RequirePermission(PERMISSIONS.SALES_MANAGE)
  @ApiOkResponse({ type: SalesInvoicePreviewDto })
  previewInvoice(@Body() dto: PreviewSalesInvoiceDto) {
    return this.invoices.preview(dto);
  }

  @Get('sales-invoices/:id')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: SalesInvoiceDetailDto })
  getInvoice(@Param('id') id: string) {
    return this.invoices.get(BigInt(id));
  }

  /** Printed invoice (BUILD_PLAN §13.7, §15): A4 PDF with the JoFotara QR; another branch's answers 404 (ADR-003 §11). */
  /** ADR-032 §12: a draft's recipe lines with the components they take and the stock on hand for them. */
  @Get('sales-invoices/:id/recipe-preview')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: RecipePreviewDto })
  recipePreview(@Param('id') id: string) {
    return this.invoices.recipePreview(BigInt(id));
  }

  @Get('sales-invoices/:id/pdf')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiFileResponse(['application/pdf'])
  async invoicePdf(@Param('id') id: string, @Query() q: ExportQueryDto) {
    const lang = q.lang ?? 'ar';
    return this.printing.exportDocument(salesInvoicePrint(await this.invoices.get(BigInt(id)), lang), lang);
  }

  @Post('sales-invoices')
  @RequirePermission(PERMISSIONS.SALES_MANAGE)
  @ApiCreatedResponse({ type: SalesInvoiceDetailDto })
  createInvoice(@Body() dto: CreateSalesInvoiceDto) {
    return this.invoices.create(dto);
  }

  @Put('sales-invoices/:id')
  @RequirePermission(PERMISSIONS.SALES_MANAGE)
  @ApiOkResponse({ type: SalesInvoiceDetailDto })
  updateInvoice(@Param('id') id: string, @Body() dto: CreateSalesInvoiceDto) {
    return this.invoices.update(BigInt(id), dto);
  }

  @Delete('sales-invoices/:id')
  @RequirePermission(PERMISSIONS.SALES_MANAGE)
  @ApiOkResponse({ type: DeletedDto })
  deleteInvoice(@Param('id') id: string) {
    return this.invoices.deleteDraft(BigInt(id));
  }

  @Post('sales-invoices/:id/post')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.SALES_POST)
  @ApiCreatedResponse({ type: SalesInvoiceDetailDto })
  postInvoice(@Param('id') id: string) {
    return this.invoices.post(BigInt(id));
  }

  // --------------------------------------------------------- sales returns

  /** Numbered page `{ items, page, pageSize, total }` (ADR-022), the caller's branches only. */
  @Get('sales-returns')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiPagedResponse(SalesReturnListItemDto)
  listReturns(@Query() q: ListSalesReturnsQueryDto) {
    return this.returns.list(q);
  }

  @Get('sales-returns/:id')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiOkResponse({ type: SalesReturnDetailDto })
  getReturn(@Param('id') id: string) {
    return this.returns.get(BigInt(id));
  }

  @Get('sales-returns/:id/pdf')
  @RequirePermission(PERMISSIONS.TENANT_READ)
  @ApiFileResponse(['application/pdf'])
  async returnPdf(@Param('id') id: string, @Query() q: ExportQueryDto) {
    const lang = q.lang ?? 'ar';
    return this.printing.exportDocument(salesReturnPrint(await this.returns.get(BigInt(id)), lang), lang);
  }

  @Post('sales-returns')
  @RequirePermission(PERMISSIONS.SALES_RETURN)
  @ApiCreatedResponse({ type: SalesReturnDetailDto })
  createReturn(@Body() dto: CreateSalesReturnDto) {
    return this.returns.create(dto);
  }

  @Put('sales-returns/:id')
  @RequirePermission(PERMISSIONS.SALES_RETURN)
  @ApiOkResponse({ type: SalesReturnDetailDto })
  updateReturn(@Param('id', ParseIdPipe) id: string, @Body() dto: CreateSalesReturnDto) {
    return this.returns.update(BigInt(id), dto);
  }

  @Delete('sales-returns/:id')
  @RequirePermission(PERMISSIONS.SALES_RETURN)
  @ApiOkResponse({ type: DeletedDto })
  deleteReturn(@Param('id') id: string) {
    return this.returns.deleteDraft(BigInt(id));
  }

  @Post('sales-returns/:id/post')
  @RequiresIdempotencyKey()
  @RequirePermission(PERMISSIONS.SALES_RETURN)
  @ApiCreatedResponse({ type: SalesReturnDetailDto })
  postReturn(@Param('id') id: string) {
    return this.returns.post(BigInt(id));
  }
}
