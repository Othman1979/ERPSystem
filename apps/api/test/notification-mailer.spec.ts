import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../src/common/config/env.validation.js';
import {
  NotificationMailer,
  NotificationMailerError,
} from '../src/platform/notifications/notification-mailer.service.js';

function mailer(values: Partial<Env> = {}) {
  const config = new ConfigService({
    BREVO_API_KEY: 'private-key-for-test',
    NOTIFY_FROM_EMAIL: 'erp@example.test',
    NOTIFY_FROM_NAME: 'ERP Test',
    ...values,
  }) as unknown as ConfigService<Env, true>;
  return new NotificationMailer(config);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('NotificationMailer', () => {
  it('sends the Brevo transactional request with the expected headers and body', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    await mailer().send({
      to: 'admin@example.test',
      subject: 'Subject',
      text: 'Text body',
      html: '<p>HTML body</p>',
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        'api-key': 'private-key-for-test',
        'content-type': 'application/json',
        accept: 'application/json',
      },
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      sender: { email: 'erp@example.test', name: 'ERP Test' },
      to: [{ email: 'admin@example.test' }],
      subject: 'Subject',
      textContent: 'Text body',
      htmlContent: '<p>HTML body</p>',
    });
  });

  it('throws with a provider status and truncated response body on non-2xx', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x'.repeat(1_000), { status: 422 }));
    const error = await mailer()
      .send({ to: 'a@example.test', subject: 's', text: 't', html: 'h' })
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ status: 422 });
    expect((error as Error).message.length).toBeLessThan(600);
    expect((error as Error).message).not.toContain('private-key-for-test');
  });

  it('uses a 15-second abort timeout', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await mailer().send({ to: 'a@example.test', subject: 's', text: 't', html: 'h' });
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(fetch.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('does not expose configured secrets in errors', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network unavailable'));
    const error = await mailer()
      .send({ to: 'a@example.test', subject: 's', text: 't', html: 'h' })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(NotificationMailerError);
    expect((error as Error).message).not.toContain('private-key-for-test');
  });

  it('is not configured unless both the key and sender are present', () => {
    expect(mailer({ BREVO_API_KEY: '' }).configured).toBe(false);
    expect(mailer({ NOTIFY_FROM_EMAIL: '' }).configured).toBe(false);
  });
});
