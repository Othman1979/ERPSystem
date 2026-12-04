/*
  Warnings:

  - A unique constraint covering the columns `[tenant_id,company_id,prefix]` on the table `journal_voucher_kinds` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateIndex
CREATE UNIQUE INDEX `journal_voucher_kinds_tenant_company_prefix_key` ON `journal_voucher_kinds`(`tenant_id`, `company_id`, `prefix`);
