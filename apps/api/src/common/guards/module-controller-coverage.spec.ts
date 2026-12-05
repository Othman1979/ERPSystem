import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const MODULE_CONTROLLERS: Record<string, 'INVENTORY' | 'TRADE' | 'PAYROLL'> = {
  'platform/einvoice/einvoice.controller.ts': 'TRADE',
  'platform/goods-notes/goods-notes.controller.ts': 'INVENTORY',
  'platform/goods-notes/receiving.controller.ts': 'INVENTORY',
  'platform/inventory/catalog.controller.ts': 'INVENTORY',
  'platform/inventory/consignment.controller.ts': 'INVENTORY',
  'platform/inventory/stock-documents.controller.ts': 'INVENTORY',
  'platform/inventory/stock-reports.controller.ts': 'INVENTORY',
  'platform/inventory/warehouses.controller.ts': 'INVENTORY',
  'platform/manufacturing/boms.controller.ts': 'INVENTORY',
  'platform/manufacturing/production-vouchers.controller.ts': 'INVENTORY',
  'platform/payroll/leave.controller.ts': 'PAYROLL',
  'platform/payroll/payroll-settlement.controller.ts': 'PAYROLL',
  'platform/payroll/payroll.controller.ts': 'PAYROLL',
  'platform/procurement/issue-requests.controller.ts': 'INVENTORY',
  'platform/procurement/procurement.controller.ts': 'TRADE',
  'platform/purchases/purchases.controller.ts': 'TRADE',
  'platform/reports/consumption.controller.ts': 'INVENTORY',
  'platform/reports/reports.controller.ts': 'TRADE',
  'platform/sales/sales-cycle.controller.ts': 'TRADE',
  'platform/sales/sales.controller.ts': 'TRADE',
  'platform/price-lists/price-lists.controller.ts': 'TRADE',
};

const CORE_HANDLER_OVERRIDES: Record<string, string[]> = {
  'platform/purchases/purchases.controller.ts': ['listInvoices'],
  'platform/sales/sales.controller.ts': ['listInvoices'],
};

const CORE_CONTROLLERS = new Set([
  'health/health.controller.ts',
  'platform/accounting/accounting.controller.ts',
  'platform/accounting/companies.controller.ts',
  'platform/accounting/company.controller.ts',
  'platform/accounting/code-sequences.controller.ts',
  'platform/accounting/fiscal.controller.ts',
  'platform/accounting/settings.controller.ts',
  'platform/admin/admin-plans.controller.ts',
  'platform/admin/admin.controller.ts',
  'platform/admin/notification-settings.controller.ts',
  'platform/auth/auth.controller.ts',
  'platform/branches/branches.controller.ts',
  'platform/cost-centers/cost-centers.controller.ts',
  'platform/document-locks/document-locks.controller.ts',
  'platform/export/tenant-export.controller.ts',
  'platform/journal/journal.controller.ts',
  'platform/monitoring/monitoring.controller.ts',
  'platform/parties/parties.controller.ts',
  'platform/reports/reports.controller.ts',
  'platform/treasury/bank-reconciliation.controller.ts',
  'platform/treasury/cheques.controller.ts',
  'platform/treasury/treasury.controller.ts',
  'platform/users/invitations.controller.ts',
  'platform/users/tenant-roles.controller.ts',
  'platform/users/users.controller.ts',
]);

function controllerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? controllerFiles(path)
      : entry.isFile() && entry.name.endsWith('.controller.ts')
        ? [relative(resolve(process.cwd(), 'src'), path).replaceAll('\\', '/')]
        : [];
  });
}

describe('controller module coverage', () => {
  it('classifies every controller as module-gated or explicitly CORE', () => {
    const sourceRoot = resolve(process.cwd(), 'src');
    const files = controllerFiles(sourceRoot);
    const unclassified = files.filter((file) => !(file in MODULE_CONTROLLERS) && !CORE_CONTROLLERS.has(file));
    const staleCoreEntries = [...CORE_CONTROLLERS].filter((file) => !files.includes(file));

    expect(unclassified).toEqual([]);
    expect(staleCoreEntries).toEqual([]);

    for (const [file, module] of Object.entries(MODULE_CONTROLLERS)) {
      const source = readFileSync(join(sourceRoot, file), 'utf8');
      expect(source).toContain(`@RequiresModule('${module}')`);
    }

    for (const [file, methods] of Object.entries(CORE_HANDLER_OVERRIDES)) {
      const source = readFileSync(join(sourceRoot, file), 'utf8');
      expect(source.match(/@RequiresModule\(null\)/g) ?? []).toHaveLength(methods.length);
      for (const method of methods) {
        const methodStart = source.indexOf(`\n  ${method}(`);
        const decoratorStart = source.lastIndexOf('\n  @Get(', methodStart);
        expect(methodStart).toBeGreaterThan(-1);
        expect(source.slice(decoratorStart, methodStart)).toContain('@RequiresModule(null)');
      }
    }
  });
});
