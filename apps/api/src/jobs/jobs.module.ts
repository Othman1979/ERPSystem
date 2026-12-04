import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClsModule } from 'nestjs-cls';
import { validateEnv } from '../common/config/env.validation.js';
import { StorageService } from '../common/storage/storage.service.js';
import { ErrorEventsService } from '../platform/monitoring/error-events.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BackupDecryptService } from './backup/backup-decrypt.service.js';
import { BackupVerifyService } from './backup/backup-verify.service.js';
import { BackupService } from './backup/backup.service.js';
import { BackupRestoreTenantService } from './backup/backup-restore-tenant.service.js';
import { ErrorDigestService } from './error-digest.service.js';
import { PasswordService } from '../platform/auth/password.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { PlatformAdminGrantService } from './platform-admin-grant.service.js';
import { PreflightService } from './preflight.service.js';
import { PurgeExpiredService } from './purge-expired.service.js';
import { TenantPurgeService } from './tenant-purge.service.js';
import { TenantStatusService } from './tenant-status.service.js';
import { TenancyModule } from '../platform/tenancy/tenancy.module.js';
import { NotificationsModule } from '../platform/notifications/notifications.module.js';
import { NotificationSendService } from './notification-send.service.js';

/**
 * Scheduled and manual jobs, run as one-shot commands (CLAUDE.md: no
 * daemons). Only config, the database and file storage: no HTTP, no e-invoice
 * worker (that job has its own module, EInvoiceJobsModule).
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ClsModule.forRoot({ global: true }),
    PrismaModule,
    TenancyModule,
    NotificationsModule,
  ],
  providers: [
    TenantStatusService,
    TenantPurgeService,
    StorageService,
    PreflightService,
    PlatformAdminGrantService,
    PasswordResetService,
    PasswordService,
    BackupService,
    BackupRestoreTenantService,
    BackupVerifyService,
    BackupDecryptService,
    ErrorDigestService,
    ErrorEventsService,
    PurgeExpiredService,
    NotificationSendService,
  ],
})
export class JobsModule {}
