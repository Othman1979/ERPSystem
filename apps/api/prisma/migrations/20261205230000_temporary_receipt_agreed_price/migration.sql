-- AlterTable
ALTER TABLE `goods_note_lines` ADD COLUMN `agreed_price` DECIMAL(18, 6) NULL;

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_code`)
SELECT r.`id`, p.code FROM `roles` r
JOIN (SELECT 'consignment.receive' AS code UNION ALL SELECT 'consignment.settle' UNION ALL SELECT 'consignment.price') p
WHERE r.`code` IN ('OWNER', 'ACCOUNTANT');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_code`)
SELECT r.`id`, 'consignment.receive' FROM `roles` r WHERE r.`code` = 'STOREKEEPER';
