import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClsModule } from 'nestjs-cls';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { CommonModule } from './common/common.module.js';
import { validateEnv } from './common/config/env.validation.js';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor.js';
import { SerializeInterceptor } from './common/interceptors/serialize.interceptor.js';
import { AuthGuard } from './common/guards/auth.guard.js';
import { PermissionsGuard } from './common/guards/permissions.guard.js';
import { PlatformAdminGuard } from './common/guards/platform-admin.guard.js';
import { TenantGuard } from './common/guards/tenant.guard.js';
import { ModulesGuard } from './common/guards/modules.guard.js';
import { CompanyGuard } from './common/guards/company.guard.js';
import { BranchGuard } from './common/guards/branch.guard.js';
import { AppThrottlerGuard, throttlers } from './common/throttle/throttle.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './platform/auth/auth.module.js';
import { AdminModule } from './platform/admin/admin.module.js';
import { BranchesModule } from './platform/branches/branches.module.js';
import { UsersModule } from './platform/users/users.module.js';
import { AccountingModule } from './platform/accounting/accounting.module.js';
import { CostCentersModule } from './platform/cost-centers/cost-centers.module.js';
import { JournalModule } from './platform/journal/journal.module.js';
import { InventoryModule } from './platform/inventory/inventory.module.js';
import { PartiesModule } from './platform/parties/parties.module.js';
import { SalesModule } from './platform/sales/sales.module.js';
import { PurchasesModule } from './platform/purchases/purchases.module.js';
import { ManufacturingModule } from './platform/manufacturing/manufacturing.module.js';
import { ProcurementModule } from './platform/procurement/procurement.module.js';
import { GoodsNotesModule } from './platform/goods-notes/goods-notes.module.js';
import { TreasuryModule } from './platform/treasury/treasury.module.js';
import { PayrollModule } from './platform/payroll/payroll.module.js';
import { EInvoiceModule } from './platform/einvoice/einvoice.module.js';
import { ReportsModule } from './platform/reports/reports.module.js';
import { ExportModule } from './platform/export/export.module.js';
import { MonitoringModule } from './platform/monitoring/monitoring.module.js';
import { TestSupportModule } from './platform/monitoring/test-support.module.js';
import { DocumentLocksModule } from './platform/document-locks/document-locks.module.js';
import { PriceListsModule } from './platform/price-lists/price-lists.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    ClsModule.forRoot({
      global: true,
      middleware: { mount: true, saveReq: true, generateId: true },
    }),
    ThrottlerModule.forRoot(throttlers),
    CommonModule,
    PrismaModule,
    HealthModule,
    AuthModule,
    UsersModule,
    BranchesModule,
    AccountingModule,
    CostCentersModule,
    JournalModule,
    InventoryModule,
    PartiesModule,
    SalesModule,
    PurchasesModule,
    ProcurementModule,
    ManufacturingModule,
    GoodsNotesModule,
    TreasuryModule,
    PayrollModule,
    DocumentLocksModule,
    PriceListsModule,
    EInvoiceModule,
    ReportsModule,
    ExportModule,
    AdminModule,
    MonitoringModule,
    // A route that fails on purpose, for the error-monitor tests only (ADR-010 §10.3).
    ...(process.env.NODE_ENV === 'test' ? [TestSupportModule] : []),
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Idempotency must run BEFORE SerializeInterceptor so stored responses
    // are already in wire format.
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: SerializeInterceptor },
    // AuthGuard first: the throttler counts a signed-in request against its user (ADR-011).
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: ModulesGuard },
    { provide: APP_GUARD, useClass: CompanyGuard },
    { provide: APP_GUARD, useClass: BranchGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: PlatformAdminGuard },
  ],
})
export class AppModule {}
