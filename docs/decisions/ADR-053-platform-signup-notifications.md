# ADR-053: Platform sign-up notifications over HTTPS

## Status

Accepted

## Context

Platform administrators need an email when a tenant signs up. The hosting
network blocks SMTP ports 587 and 465, so SMTP cannot be used reliably.
Sending a provider request from the registration transaction would also make
sign-up availability depend on an external service.

## Decision

- Send mail through Brevo's transactional HTTPS API.
- Store platform notification settings in the control database.
- During either shared or isolated registration, read the singleton setting and
  enqueue a pre-rendered `SIGNUP` row in the same control-database transaction
  that creates the tenant. The recipient is resolved at enqueue time so later
  setting changes do not redirect notifications that are already pending.
- Never make an HTTP request as part of sign-up. A one-shot Cron command
  delivers up to 20 due pending rows per run. Cron uses `flock` to prevent
  overlapping runs; failed sends retry with bounded backoff and become
  terminal after six attempts.
- If Brevo is not configured, the job leaves pending rows untouched.

## Consequences

Sign-up is independent of provider availability. Notifications are durable and
retryable, while changes to the configured recipient affect only subsequently
enqueued notifications. Operators must configure the Brevo API key and verified
sender email before enabling notifications.
