INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_code`)
SELECT `id`, 'journal.unpost' FROM `roles` WHERE `code` IN ('OWNER', 'ACCOUNTANT');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_code`)
SELECT `id`, 'treasury.unpost' FROM `roles` WHERE `code` IN ('OWNER', 'ACCOUNTANT');
