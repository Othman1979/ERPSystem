-- AlterTable
ALTER TABLE `document_sequences` MODIFY `prefix` VARCHAR(40) NOT NULL;

-- AlterTable
ALTER TABLE `journal_entries` ADD COLUMN `voucher_kind_id` BIGINT UNSIGNED NULL;

-- CreateTable
CREATE TABLE `journal_voucher_kinds` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `tenant_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `name_ar` VARCHAR(100) NOT NULL,
    `name_en` VARCHAR(100) NULL,
    `prefix` VARCHAR(10) NOT NULL,
    `start_number` INTEGER NOT NULL DEFAULT 1,
    `padding` INTEGER NOT NULL DEFAULT 4,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_by` BIGINT UNSIGNED NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `journal_voucher_kinds_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `journal_voucher_kinds_tenant_id_company_id_code_key`(`tenant_id`, `company_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `journal_entries_tenant_id_voucher_kind_id_idx` ON `journal_entries`(`tenant_id`, `voucher_kind_id`);

-- AddForeignKey
ALTER TABLE `journal_voucher_kinds` ADD CONSTRAINT `journal_voucher_kinds_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `journal_voucher_kinds` ADD CONSTRAINT `journal_voucher_kinds_tenant_id_company_id_fkey` FOREIGN KEY (`tenant_id`, `company_id`) REFERENCES `companies`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `journal_entries` ADD CONSTRAINT `journal_entries_tenant_id_voucher_kind_id_fkey` FOREIGN KEY (`tenant_id`, `voucher_kind_id`) REFERENCES `journal_voucher_kinds`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;
