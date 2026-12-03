# تقرير المرحلة 33 — المعاملة الضريبية للعميل

## 1. الإنجاز مقابل المخرجات

- أضيفت معاملات `STANDARD` و`EXEMPT_ENTITY` و`DEVELOPMENT_ZONE` و`EXPORT` إلى بطاقات الأطراف ومستندات دورة البيع.
- أضيفت الفئة المستأجرية `ZERO_RATED_O`، مع فرضها على أسطر المبيعات للعملاء غير STANDARD والتحقق من وثائق الإعفاء.
- أضيفت أنواع التجارة في JoFotara، وتقسيم أساس المبيعات الصفرية حسب المعاملة في ملخص الضريبة.
- حدّثت واجهات العميل والمبيعات والتقارير والطباعة، وأضيف [ADR-048](../decisions/ADR-048-customer-tax-treatment.md).

## 2. الجداول والترحيلات

- أضيفت أعمدة المعاملة والوثائق إلى `parties`، ولقطات المعاملة إلى `sales_invoices` و`sales_returns` و`sales_quotes` و`sales_orders`.
- الترحيل: `20261201221804_customer_tax_treatment`.
- SQL:

```sql
ALTER TABLE `parties` ADD COLUMN `tax_exemption_expires_at` DATE NULL,
    ADD COLUMN `tax_exemption_ref` VARCHAR(100) NULL,
    ADD COLUMN `tax_treatment` ENUM('STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT') NOT NULL DEFAULT 'STANDARD';

ALTER TABLE `sales_invoices` ADD COLUMN `tax_treatment` ENUM('STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT') NOT NULL DEFAULT 'STANDARD';

ALTER TABLE `sales_orders` ADD COLUMN `tax_treatment` ENUM('STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT') NOT NULL DEFAULT 'STANDARD';

ALTER TABLE `sales_quotes` ADD COLUMN `tax_treatment` ENUM('STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT') NOT NULL DEFAULT 'STANDARD';

ALTER TABLE `sales_returns` ADD COLUMN `tax_treatment` ENUM('STANDARD', 'EXEMPT_ENTITY', 'DEVELOPMENT_ZONE', 'EXPORT') NOT NULL DEFAULT 'STANDARD';
```

## 3. نقاط API والشاشات

- امتدّت واجهات الأطراف والفواتير والعروض والأوامر والمرتجعات وملخص الضريبة لتضم المعاملة والحقول التابعة لها.
- أضيفت حقول المعاملة والوثائق إلى نموذج الطرف؛ وتظهر ملاحظة المعاملة الصفرية وتسعير السعر الشامل في شاشات البيع والعروض والأوامر.
- تعرض فاتورة PDF المعاملة ومرجع الإعفاء للعميل غير STANDARD.

## 4. نتائج اختبارات القبول

- CT1–CT10: نجحت جميعها في `golden-customer-tax.e2e.spec.ts` (10/10).
- نجح اختبار عزل المستأجرين وإنشاء `ZERO_RATED_O` لكل مستأجر تحت الاستخدام المتزامن.
- نجح ميزان المراجعة، ولم يُظهر `stock:verify` أي فروق.
- `pnpm typecheck` و`pnpm lint`: نجحا.
- اختبارات API الكاملة: 173 مجموعة ناجحة، مجموعة واحدة متخطاة؛ 1,958 اختباراً ناجحاً و7 متخطاة. أُنهي Jest بعد ملخص النجاح لأنه لم يخرج بسبب مقابض مفتوحة.
- اختبارات الويب الكاملة: 123 ملفاً و974 اختباراً ناجحاً.
- السجلات: `/home/ubuntu/logs/customer-tax-1796163380/golden-customer-tax-e2e.log`, `typecheck.log`, `lint.log`, `full-test.log`, `web-test.log`.

## 5. أوامر التشغيل والنشر

- لا أوامر تشغيل أو مهام مجدولة جديدة؛ يُنشر الترحيل مع ترحيلات Prisma المعتادة.

## 6. المشاكل المعروفة والديون التقنية

- لم تُظهر الاختبارات إخفاقات؛ API Jest لم يخرج تلقائياً بعد ملخصه بسبب مقابض مفتوحة، لذلك أُوقف يدوياً بعد اكتمال جميع مجموعات الاختبار.

## 7. القرارات

- [ADR-048 — المعاملة الضريبية للعميل](../decisions/ADR-048-customer-tax-treatment.md).
- تحديث §1 من [ADR-0005](../decisions/0005-jofotara-fields.md).

## 8. ما يلزم قبل المرحلة التالية

- لا توجد عناصر تحقق متبقية لهذه المرحلة.
