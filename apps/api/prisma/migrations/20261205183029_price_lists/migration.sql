-- AlterTable
ALTER TABLE `parties` ADD COLUMN `default_price_list_id` BIGINT UNSIGNED NULL;

-- AlterTable
ALTER TABLE `sales_invoices` ADD COLUMN `price_list_id` BIGINT UNSIGNED NULL;

-- AlterTable
ALTER TABLE `sales_orders` ADD COLUMN `price_list_id` BIGINT UNSIGNED NULL;

-- AlterTable
ALTER TABLE `sales_quotes` ADD COLUMN `price_list_id` BIGINT UNSIGNED NULL;

-- CreateTable
CREATE TABLE `price_lists` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `tenant_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(30) NOT NULL,
    `name_ar` VARCHAR(191) NOT NULL,
    `name_en` VARCHAR(191) NULL,
    `is_system` BOOLEAN NOT NULL DEFAULT false,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` BIGINT UNSIGNED NULL,

    INDEX `price_lists_tenant_id_company_id_is_active_idx`(`tenant_id`, `company_id`, `is_active`),
    UNIQUE INDEX `price_lists_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `price_lists_tenant_id_company_id_id_key`(`tenant_id`, `company_id`, `id`),
    UNIQUE INDEX `price_lists_tenant_id_company_id_code_key`(`tenant_id`, `company_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `item_prices` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `tenant_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `price_list_id` BIGINT UNSIGNED NOT NULL,
    `item_id` BIGINT UNSIGNED NOT NULL,
    `unit_id` BIGINT UNSIGNED NOT NULL,
    `price` DECIMAL(18, 3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `updated_by` BIGINT UNSIGNED NULL,

    INDEX `item_prices_tenant_id_company_id_item_id_idx`(`tenant_id`, `company_id`, `item_id`),
    INDEX `item_prices_tenant_id_company_id_price_list_id_idx`(`tenant_id`, `company_id`, `price_list_id`),
    UNIQUE INDEX `item_prices_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `item_prices_tenant_id_price_list_id_item_id_unit_id_key`(`tenant_id`, `price_list_id`, `item_id`, `unit_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `price_lists` ADD CONSTRAINT `price_lists_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `price_lists` ADD CONSTRAINT `price_lists_tenant_id_company_id_fkey` FOREIGN KEY (`tenant_id`, `company_id`) REFERENCES `companies`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_prices` ADD CONSTRAINT `item_prices_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_prices` ADD CONSTRAINT `item_prices_tenant_id_company_id_fkey` FOREIGN KEY (`tenant_id`, `company_id`) REFERENCES `companies`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_prices` ADD CONSTRAINT `item_prices_tenant_id_price_list_id_fkey` FOREIGN KEY (`tenant_id`, `price_list_id`) REFERENCES `price_lists`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_prices` ADD CONSTRAINT `item_prices_tenant_id_item_id_fkey` FOREIGN KEY (`tenant_id`, `item_id`) REFERENCES `items`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `item_prices` ADD CONSTRAINT `item_prices_tenant_id_unit_id_fkey` FOREIGN KEY (`tenant_id`, `unit_id`) REFERENCES `units`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `parties` ADD CONSTRAINT `parties_tenant_id_default_price_list_id_fkey` FOREIGN KEY (`tenant_id`, `default_price_list_id`) REFERENCES `price_lists`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_invoices` ADD CONSTRAINT `sales_invoices_tenant_id_price_list_id_fkey` FOREIGN KEY (`tenant_id`, `price_list_id`) REFERENCES `price_lists`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_quotes` ADD CONSTRAINT `sales_quotes_tenant_id_price_list_id_fkey` FOREIGN KEY (`tenant_id`, `price_list_id`) REFERENCES `price_lists`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_tenant_id_price_list_id_fkey` FOREIGN KEY (`tenant_id`, `price_list_id`) REFERENCES `price_lists`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Create the company-scoped system lists for existing companies.
INSERT IGNORE INTO `price_lists` (`tenant_id`, `company_id`, `code`, `name_ar`, `name_en`, `is_system`, `is_active`, `created_at`, `updated_at`)
SELECT `tenant_id`, `id`, 'RETAIL', 'التجزئة', 'Retail', TRUE, TRUE, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `companies`;

INSERT IGNORE INTO `price_lists` (`tenant_id`, `company_id`, `code`, `name_ar`, `name_en`, `is_system`, `is_active`, `created_at`, `updated_at`)
SELECT `tenant_id`, `id`, 'WHOLESALE', 'الجملة', 'Wholesale', TRUE, TRUE, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `companies`;

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_code`)
SELECT `id`, 'price.manage' FROM `roles` WHERE `code` IN ('OWNER', 'ACCOUNTANT', 'STOREKEEPER');
