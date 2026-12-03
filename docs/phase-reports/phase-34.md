# تقرير المرحلة 34 — المعاملة الضريبية للمورد

## 1. الإنجاز مقابل المخرجات

- أضيفت معاملة مستقلة للمورد (`STANDARD` و`ZERO_RATED` و`EXEMPT`) مع لقطات على فواتير الشراء والمرتجعات والعروض والأوامر.
- فُرضت الفئة النظامية ومعدل الصفر للمورد غير القياسي على أسطر الشراء، مع إعادة حل المعاملة عند التحويل والتحقق من لقطة فاتورة الشراء عند الترحيل.
- أضيف تقسيم أساس المشتريات ومرتجعاتها وصافيها حسب معاملة المورد إلى ملخص الضريبة.
- حدّثت واجهات الأطراف والشراء والتقارير، وأضيف [ADR-050](../decisions/ADR-050-supplier-tax-treatment.md).

## 2. الجداول والترحيلات

- أضيفت `supplier_tax_treatment` إلى `parties` و`purchase_invoices` و`purchase_orders` و`purchase_quotes` و`purchase_returns`؛ القيم القديمة افتراضها `STANDARD`.
- الترحيل: `20261203143704_supplier_tax_treatment`.
- SQL الناتج:

```sql
ALTER TABLE `parties` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
ALTER TABLE `purchase_invoices` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
ALTER TABLE `purchase_orders` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
ALTER TABLE `purchase_quotes` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
ALTER TABLE `purchase_returns` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
```

## 3. نقاط API والشاشات

- يتضمن عقد الأطراف المعاملة الجديدة، مع رفض المعاملة غير القياسية للطرف `CUSTOMER`.
- تعرض بطاقة الطرف معاملة المورد للمورد و`BOTH`، ويُعاد الحقل المخفي إلى `STANDARD` عند تغيير نوع الطرف.
- تعرض نماذج الشراء ملاحظة أن الضريبة 0% للمورد غير القياسي؛ وتفرض الخدمات الفئة النظامية من جهة الخادم.
- أضيف تقسيم المشتريات المعفاة والصفرية إلى ملخص الضريبة.

## 4. نتائج اختبارات القبول

- نجح `golden-supplier-tax.e2e.spec.ts` على MariaDB: 3/3؛ ونجح `golden-procurement.e2e.spec.ts` مع `supplier-tax.spec.ts`: مجموع 17 اختباراً.
- نجحت اختبارات الويب المتأثرة: 6 ملفات، 44 اختباراً؛ ثم أعيد تشغيل `PurchaseOrdersPage.spec.tsx` بعد إضافة اختبار معاملة المورد، ونجحت 16/16.
- نجح `pnpm typecheck` و`pnpm lint`.
- ولّد API-client بنجاح من OpenAPI للخادم المحلي المبني. استُخدمت قاعدة اختبار معزولة `erp_supplier_tax_test_1796308610`؛ لم تُعدّل `erp_test`.

## 5. أوامر التشغيل والنشر

- ينشر ترحيل Prisma الجديد مع الترحيلات المعتادة؛ لم تتغير أوامر تشغيل أو مهام مجدولة.

## 6. المشاكل المعروفة والديون التقنية

- لا توجد ملاحظات حتى الآن.

## 7. القرارات

- [ADR-050 — المعاملة الضريبية للمورد](../decisions/ADR-050-supplier-tax-treatment.md).

## 8. ما يلزم قبل المرحلة التالية

- استكمال نتائج الاختبارات والتأكد من مزامنة API-client قبل دمج المرحلة.
