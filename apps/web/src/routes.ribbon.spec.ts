import { describe, expect, it } from 'vitest';
import { ALL_ROUTES, APP_GROUPS } from './routes';

const reportsGroup = () => APP_GROUPS.find((group) => group.label === 'nav.groupReports')!;
const routeOf = (key: string) => ALL_ROUTES.find((route) => route.key === key)!;

describe('system reports in one ribbon group', () => {
  it('places voucher type settings in the company settings section', () => {
    const route = routeOf('voucherTypes');
    expect(route.path).toBe('/settings/voucher-types');
    expect(route.permission).toBe('settings.manage');
    expect(route.section).toBe('nav.sectionCompany');
    expect(APP_GROUPS.find((group) => group.routes.includes(route))?.label).toBe('nav.groupAdmin');
  });

  it('places price list settings in the company settings section for Trade', () => {
    const route = routeOf('priceListSettings');
    expect(route.path).toBe('/settings/price-lists');
    expect(route.permission).toBe('settings.manage');
    expect(route.module).toBe('TRADE');
    expect(route.section).toBe('nav.sectionCompany');
    expect(APP_GROUPS.find((group) => group.routes.includes(route))?.label).toBe('nav.groupAdmin');
  });

  it('places report routes and route buttons in the Reports group after Inventory', () => {
    const labels = APP_GROUPS.map((group) => group.label);
    const inventoryIndex = labels.indexOf('nav.groupInventory');
    const reportsIndex = labels.indexOf('nav.groupReports');
    expect(reportsIndex).toBe(inventoryIndex + 1);
    expect(labels[reportsIndex + 1]).toBe('nav.groupAdmin');

    const reports = reportsGroup();
    expect(reports.tone).toBe('reports');
    expect(reports.routes.map((route) => route.key)).toEqual(['reports', 'consumption', 'recipeSales']);
    expect(reports.routes.find((route) => route.key === 'reports')?.ribbon).toBe(false);
    expect(routeOf('reports').path).toBe('/reports');
    expect(routeOf('consumption').section).toBe('nav.groupInventory');
    expect(routeOf('recipeSales').section).toBe('nav.groupInventory');
    const inventoryRoutes = APP_GROUPS.find((group) => group.label === 'nav.groupInventory')!.routes.map((route) => route.key);
    expect(inventoryRoutes).not.toContain('consumption');
    expect(inventoryRoutes).not.toContain('recipeSales');
  });

  it('centralizes every report link under its requested section exactly once', () => {
    const links = reportsGroup().links ?? [];
    expect(links.map((link) => link.to)).toEqual([
      '/reports?tab=tb',
      '/reports?tab=is',
      '/reports?tab=bs',
      '/reports?tab=cf',
      '/reports?tab=gl',
      '/reports?tab=cc',
      '/reports?tab=tax',
      '/reports?tab=statement',
      '/reports?tab=aging',
      '/reports?tab=sales',
      '/reports?tab=price-lists',
      '/reports?tab=purchases',
      '/stock?tab=movements',
      '/stock?tab=valuation',
      '/reports?tab=items',
      '/payroll?tab=reports',
    ]);
    expect(links.map((link) => link.section)).toEqual([
      ...Array(7).fill('nav.groupAccounting'),
      ...Array(2).fill('nav.sectionPartyReports'),
      'nav.groupSales',
      'nav.groupSales',
      'nav.groupPurchases',
      ...Array(3).fill('nav.groupInventory'),
      'nav.groupPayroll',
    ]);
    expect(links.filter((link) => link.to === '/reports?tab=statement')).toHaveLength(1);
    expect(links.filter((link) => link.to === '/reports?tab=aging')).toHaveLength(1);
    expect(APP_GROUPS.filter((group) => group.label !== 'nav.groupReports').flatMap((group) => group.links ?? []))
      .toEqual([]);
  });
});
