import { describe, expect, it } from '@jest/globals';
import { SignupNotificationTemplate } from '../src/platform/notifications/signup-notification-template.js';

describe('SignupNotificationTemplate', () => {
  it('escapes user-provided values in HTML and renders Amman time', () => {
    const rendered = SignupNotificationTemplate.render({
      tenantName: '<script>alert("x")</script>',
      companyName: 'Company & Co',
      ownerName: 'Owner <unsafe>',
      ownerEmail: 'owner@example.test',
      status: 'TRIAL',
      createdAt: new Date('2026-12-04T09:05:00.000Z'),
      platformUrl: 'https://erp.example.test/platform',
    });

    expect(rendered.subject).toBe('تسجيل جديد: <script>alert("x")</script> / New sign-up');
    expect(rendered.htmlBody).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(rendered.htmlBody).toContain('Company &amp; Co');
    expect(rendered.htmlBody).toContain('Owner &lt;unsafe&gt;');
    expect(rendered.htmlBody).not.toContain('<script>');
    expect(rendered.textBody).toContain('04/12/2026 12:05 (Asia/Amman)');
    expect(rendered.textBody).toContain('New sign-up on ERP Cloud');
  });
});
