-- AlterTable
ALTER TABLE `parties` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE `purchase_invoices` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE `purchase_orders` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE `purchase_quotes` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE `purchase_returns` ADD COLUMN `supplier_tax_treatment` ENUM('STANDARD', 'ZERO_RATED', 'EXEMPT') NOT NULL DEFAULT 'STANDARD';
