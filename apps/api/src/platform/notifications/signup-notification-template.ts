export interface SignupNotificationContent {
  tenantName: string;
  companyName: string;
  ownerName: string;
  ownerEmail: string;
  status: string;
  createdAt: Date;
  platformUrl: string;
}

export interface RenderedSignupNotification {
  subject: string;
  textBody: string;
  htmlBody: string;
}

export class SignupNotificationTemplate {
  static render(input: SignupNotificationContent): RenderedSignupNotification {
    const time = ammanDateTime(input.createdAt);
    const status =
      input.status === 'PENDING_APPROVAL'
        ? 'بانتظار الموافقة / Pending approval'
        : 'فترة تجريبية / Trial';
    const textBody = [
      'تسجيل جديد في ERP Cloud',
      `اسم المستأجر: ${input.tenantName}`,
      `اسم الشركة: ${input.companyName}`,
      `اسم المالك: ${input.ownerName}`,
      `البريد الإلكتروني: ${input.ownerEmail}`,
      `الحالة: ${status}`,
      `التاريخ والوقت: ${time} (Asia/Amman)`,
      '',
      'New sign-up on ERP Cloud',
      `Tenant name: ${input.tenantName}`,
      `Company name: ${input.companyName}`,
      `Owner name: ${input.ownerName}`,
      `Owner email: ${input.ownerEmail}`,
      `Status: ${status}`,
      `Date and time: ${time} (Asia/Amman)`,
      '',
      input.platformUrl,
    ].join('\n');
    const platformUrl = escapeHtml(input.platformUrl);
    const htmlBody = [
      '<div dir="rtl" lang="ar">',
      '<h2>تسجيل جديد في ERP Cloud</h2>',
      `<p>اسم المستأجر: ${escapeHtml(input.tenantName)}</p>`,
      `<p>اسم الشركة: ${escapeHtml(input.companyName)}</p>`,
      `<p>اسم المالك: ${escapeHtml(input.ownerName)}</p>`,
      `<p>البريد الإلكتروني: ${escapeHtml(input.ownerEmail)}</p>`,
      `<p>الحالة: ${status}</p>`,
      `<p>التاريخ والوقت: ${time} (Asia/Amman)</p>`,
      '</div>',
      '<div lang="en">',
      '<h2>New sign-up on ERP Cloud</h2>',
      `<p>Tenant name: ${escapeHtml(input.tenantName)}</p>`,
      `<p>Company name: ${escapeHtml(input.companyName)}</p>`,
      `<p>Owner name: ${escapeHtml(input.ownerName)}</p>`,
      `<p>Owner email: ${escapeHtml(input.ownerEmail)}</p>`,
      `<p>Status: ${status}</p>`,
      `<p>Date and time: ${time} (Asia/Amman)</p>`,
      '</div>',
      `<p><a href="${platformUrl}">${platformUrl}</a></p>`,
    ].join('');
    return {
      subject: `تسجيل جديد: ${input.tenantName} / New sign-up`,
      textBody,
      htmlBody,
    };
  }
}

function ammanDateTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Amman',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('day')}/${value('month')}/${value('year')} ${value('hour')}:${value('minute')}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character]!;
  });
}
