import type { TFunction } from 'i18next';
import { ApiError } from '@erp/api-client';

/** Translated text for a failed API call (the standard errors.<CODE> lookup). */
export function apiErrorText(
  t: TFunction,
  err: unknown,
  extra?: Record<string, unknown>,
): string {
  if (!(err instanceof ApiError)) return t('errors.INTERNAL');
  const details = err.details ?? {};
  const rawDate = details.date;
  const match = typeof rawDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(rawDate) : null;
  return t(`errors.${err.code}`, {
    ...details,
    ...(match ? { year: match[1], date: `${match[3]}/${match[2]}/${match[1]}` } : {}),
    ...extra,
    defaultValue: err.message,
  });
}
