import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { NotificationMailer } from '../src/platform/notifications/notification-mailer.service.js';
import { NotificationSendService } from '../src/jobs/notification-send.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

function setup({
  configured = true,
  attempts = 0,
  sendError,
}: {
  configured?: boolean;
  attempts?: number;
  sendError?: Error;
} = {}) {
  const row = {
    id: 1n,
    recipient: 'admin@example.test',
    subject: 'Subject',
    textBody: 'Text',
    htmlBody: '<p>Html</p>',
    attempts,
  };
  const findMany = jest.fn<() => Promise<typeof row[]>>().mockResolvedValue([row]);
  const update = jest.fn<(args: unknown) => Promise<typeof row>>().mockResolvedValue(row);
  const control = jest.fn().mockReturnValue({ platformNotification: { findMany, update } });
  const prisma = { control } as unknown as PrismaService;
  const send = sendError
    ? jest.fn<() => Promise<void>>().mockRejectedValue(sendError)
    : jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const mailer = { configured, send } as unknown as NotificationMailer;
  return { service: new NotificationSendService(prisma, mailer), findMany, update, control, send };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('NotificationSendService', () => {
  it('marks a successful delivery SENT with sentAt', async () => {
    const ctx = setup();
    await expect(ctx.service.run()).resolves.toMatchObject({
      configured: true,
      selected: 1,
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(ctx.update).toHaveBeenCalledWith({
      where: { id: 1n },
      data: { status: 'SENT', sentAt: expect.any(Date), lastError: null },
    });
  });

  it.each([
    [0, 1],
    [1, 5],
    [2, 15],
    [3, 60],
    [4, 180],
  ])('increments attempts and schedules attempt %i after %i minutes', async (attempts, delayMinutes) => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    const ctx = setup({ attempts, sendError: new Error('provider down') });
    await expect(ctx.service.run()).resolves.toMatchObject({ retried: 1, failed: 0 });
    expect(ctx.update).toHaveBeenCalledWith({
      where: { id: 1n },
      data: {
        attempts: attempts + 1,
        status: 'PENDING',
        lastError: 'provider down',
        nextAttemptAt: new Date(now.getTime() + delayMinutes * 60_000),
      },
    });
  });

  it('marks the sixth failure FAILED', async () => {
    const ctx = setup({ attempts: 5, sendError: new Error('provider down') });
    await expect(ctx.service.run()).resolves.toMatchObject({ retried: 0, failed: 1 });
    expect(ctx.update).toHaveBeenCalledWith({
      where: { id: 1n },
      data: expect.objectContaining({ attempts: 6, status: 'FAILED', lastError: 'provider down' }),
    });
  });

  it('leaves pending rows untouched when the mailer is not configured', async () => {
    const ctx = setup({ configured: false });
    await expect(ctx.service.run()).resolves.toMatchObject({
      configured: false,
      selected: 0,
      sent: 0,
      retried: 0,
      failed: 0,
    });
    expect(ctx.findMany).not.toHaveBeenCalled();
    expect(ctx.update).not.toHaveBeenCalled();
  });
});
