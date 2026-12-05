import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../common/config/env.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { SignupNotificationTemplate } from './signup-notification-template.js';

interface SignupNotificationInput {
  tenantId: bigint;
  tenantName: string;
  companyName: string;
  ownerName: string;
  ownerEmail: string;
  status: string;
  createdAt: Date;
}

@Injectable()
export class SignupNotificationService {
  private readonly logger = new Logger(SignupNotificationService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  async enqueue(tx: Prisma.TransactionClient, input: SignupNotificationInput): Promise<void> {
    try {
      const settings = await tx.platformSetting.findUnique({ where: { id: 1 } });
      if (!settings?.signupNotifyEnabled || !settings.signupNotifyEmail) return;

      const content = SignupNotificationTemplate.render({
        ...input,
        platformUrl: `${this.config.get('CORS_ORIGIN', { infer: true }).replace(/\/+$/, '')}/platform`,
      });
      await tx.platformNotification.create({
        data: {
          kind: 'SIGNUP',
          tenantId: input.tenantId,
          recipient: settings.signupNotifyEmail,
          ...content,
        },
      });
    } catch {
      this.logger.warn('Could not enqueue signup notification');
    }
  }
}
