-- CreateTable
CREATE TABLE `tenant_modules` (
    `tenant_id` BIGINT UNSIGNED NOT NULL,
    `module` ENUM('INVENTORY', 'TRADE', 'PAYROLL') NOT NULL,
    `enabled_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `enabled_by_user_id` BIGINT UNSIGNED NULL,

    PRIMARY KEY (`tenant_id`, `module`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenant_modules` ADD CONSTRAINT `tenant_modules_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing tenants retain the modules they had before module access was introduced.
INSERT INTO `tenant_modules` (`tenant_id`, `module`)
SELECT `id`, 'INVENTORY' FROM `tenants` WHERE `status` <> 'PENDING_APPROVAL'
UNION ALL
SELECT `id`, 'TRADE' FROM `tenants` WHERE `status` <> 'PENDING_APPROVAL'
UNION ALL
SELECT `id`, 'PAYROLL' FROM `tenants` WHERE `status` <> 'PENDING_APPROVAL';
