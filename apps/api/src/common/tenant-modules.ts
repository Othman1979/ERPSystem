export const TENANT_MODULE_CODES = ['INVENTORY', 'TRADE', 'PAYROLL'] as const;
export type TenantModuleCode = (typeof TENANT_MODULE_CODES)[number];

export const DEFAULT_TENANT_MODULES: readonly TenantModuleCode[] = TENANT_MODULE_CODES;

export function effectiveTenantModules(modules: readonly TenantModuleCode[]): TenantModuleCode[] {
  const effective = new Set(modules);
  if (effective.has('TRADE')) effective.add('INVENTORY');
  return TENANT_MODULE_CODES.filter((module) => effective.has(module));
}
