import { Injectable } from '@nestjs/common';
import { NotificationMailer } from '../platform/notifications/notification-mailer.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const BACKOFF_MINUTES = [1, 5, 15, 60, 180] as const;
const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 6;
const ERROR_LIMIT = 2_000;

@Injectable()
export class NotificationSendService {
  // systemPrisma: the platform notification outbox lives in the control database.
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: NotificationMailer,
  ) {}

  async run() {
    if (!this.mailer.configured) {
      return { configured: false, selected: 0, sent: 0, retried: 0, failed: 0 };
    }

    const now = new Date();
    const rows = await this.prisma.control().platformNotification.findMany({
      where: { status: 'PENDING', nextAttemptAt: { lte: now } },
      orderBy: { id: 'asc' },
      take: BATCH_SIZE,
    });
    let sent = 0;
    let retried = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        await this.mailer.send({
          to: row.recipient,
          subject: row.subject,
          text: row.textBody,
          html: row.htmlBody,
        });
        await this.prisma.control().platformNotification.update({
          where: { id: row.id },
          data: { status: 'SENT', sentAt: new Date(), lastError: null },
        });
        sent += 1;
      } catch (error) {
        const attempts = row.attempts + 1;
        const terminal = attempts >= MAX_ATTEMPTS;
        const minutes = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)]!;
        const message = error instanceof Error ? error.message : String(error);
        await this.prisma.control().platformNotification.update({
          where: { id: row.id },
          data: {
            attempts,
            status: terminal ? 'FAILED' : 'PENDING',
            lastError: message.slice(0, ERROR_LIMIT),
            nextAttemptAt: terminal ? now : new Date(now.getTime() + minutes * 60_000),
          },
        });
        if (terminal) failed += 1;
        else retried += 1;
      }
    }
    return { configured: true, selected: rows.length, sent, retried, failed };
  }
}
