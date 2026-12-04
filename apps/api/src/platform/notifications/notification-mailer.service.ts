import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../common/config/env.validation.js';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const ERROR_BODY_LIMIT = 500;

export interface NotificationEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export class NotificationMailerError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'NotificationMailerError';
  }
}

@Injectable()
export class NotificationMailer {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get configured(): boolean {
    return Boolean(
      this.config.get('BREVO_API_KEY', { infer: true }) &&
      this.config.get('NOTIFY_FROM_EMAIL', { infer: true }),
    );
  }

  get fromEmail(): string {
    return this.config.get('NOTIFY_FROM_EMAIL', { infer: true });
  }

  async send(email: NotificationEmail): Promise<void> {
    const apiKey = this.config.get('BREVO_API_KEY', { infer: true });
    const fromEmail = this.config.get('NOTIFY_FROM_EMAIL', { infer: true });
    if (!apiKey || !fromEmail) throw new NotificationMailerError('Brevo mailer is not configured', null);

    let response: Response;
    try {
      response = await fetch(BREVO_URL, {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: {
            email: fromEmail,
            name: this.config.get('NOTIFY_FROM_NAME', { infer: true }),
          },
          to: [{ email: email.to }],
          subject: email.subject,
          textContent: email.text,
          htmlContent: email.html,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed';
      throw new NotificationMailerError(`Brevo request failed: ${message.slice(0, ERROR_BODY_LIMIT)}`, null);
    }

    if (!response.ok) {
      const body = (await response.text()).slice(0, ERROR_BODY_LIMIT);
      throw new NotificationMailerError(`Brevo request failed with status ${response.status}: ${body}`, response.status);
    }
  }
}
