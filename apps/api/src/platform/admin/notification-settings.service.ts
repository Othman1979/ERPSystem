import { Injectable } from '@nestjs/common';
import { ClsServiceManager } from 'nestjs-cls';
import { AuditService } from '../../common/audit/audit.service.js';
import type { RequestContext } from '../../common/cls/cls.types.js';
import { DomainError } from '../../common/errors/domain.error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { NotificationMailer, NotificationMailerError } from '../notifications/notification-mailer.service.js';
import type { TestNotificationDto, UpdateNotificationSettingsDto } from './dto/notification-settings.dto.js';

@Injectable()
export class NotificationSettingsService {
  // systemPrisma: platform notification settings and audit rows belong to the control database.
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: NotificationMailer,
  ) {}

  async get() {
    const settings = await this.prisma.control().platformSetting.findUnique({ where: { id: 1 } });
    return {
      signupNotifyEnabled: settings?.signupNotifyEnabled ?? false,
      signupNotifyEmail: settings?.signupNotifyEmail ?? null,
      mailerConfigured: this.mailer.configured,
      fromEmail: this.mailer.fromEmail,
    };
  }

  async update(dto: UpdateNotificationSettingsDto) {
    const email = dto.signupNotifyEmail?.trim() || null;
    if (dto.signupNotifyEnabled && !email) {
      throw new DomainError(ErrorCode.VALIDATION, 'Signup notifications require a recipient email');
    }
    const cls = ClsServiceManager.getClsService<RequestContext>();
    const updatedByUserId = cls.get('userId') ?? null;

    await this.prisma.control().$transaction(async (tx) => {
      await tx.platformSetting.upsert({
        where: { id: 1 },
        create: {
          id: 1,
          signupNotifyEnabled: dto.signupNotifyEnabled,
          signupNotifyEmail: email,
          updatedByUserId,
        },
        update: {
          signupNotifyEnabled: dto.signupNotifyEnabled,
          signupNotifyEmail: email,
          updatedByUserId,
        },
      });
      await this.audit.log(
        {
          tenantId: null,
          action: 'platform.notification_settings.update',
          entityType: 'platform_setting',
          entityId: '1',
          after: { signupNotifyEnabled: dto.signupNotifyEnabled, signupNotifyEmail: email },
        },
        tx,
      );
    });
    return this.get();
  }

  async sendTest(dto: TestNotificationDto) {
    const settings = await this.prisma.control().platformSetting.findUnique({ where: { id: 1 } });
    const to = dto.email ?? settings?.signupNotifyEmail;
    if (!this.mailer.configured || !to) {
      throw new DomainError(ErrorCode.NOTIFICATION_NOT_CONFIGURED, 'Mailer or recipient is not configured');
    }
    try {
      await this.mailer.send({
        to,
        subject: 'رسالة تجريبية / Test notification',
        text: 'هذه رسالة اختبار لإشعارات المنصة.\nThis is a test of platform notifications.',
        html: '<p dir="rtl">هذه رسالة اختبار لإشعارات المنصة.</p><p>This is a test of platform notifications.</p>',
      });
    } catch (error) {
      const providerStatus = error instanceof NotificationMailerError ? error.status : null;
      throw new DomainError(ErrorCode.NOTIFICATION_SEND_FAILED, 'Notification provider send failed', {
        providerStatus,
      });
    }
    return { sent: true };
  }
}
