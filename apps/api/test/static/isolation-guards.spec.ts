/**
 * Phase 10.4 — tenant isolation, static guards (ADR-010 §10.4, CLAUDE.md
 * «تعدد المستأجرين»). They read the source, so a change that weakens the
 * isolation fails here before any request is made:
 *  - every raw SQL on a tenant table filters on tenant_id;
 *  - the unrestricted client (systemPrisma) is used only in reviewed files,
 *    each with a comment saying why; a new use fails until it is reviewed;
 *  - no DTO or route parameter takes a tenantId, except choosing among the
 *    user's own memberships at sign-in.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TENANT_MODELS } from '../../src/prisma/tenant-prisma.js';
import { API_DIR, RAW_CALL, rawSql, read, sourceFiles, tenantTables, usesSystemPrisma } from './isolation-scan.js';

/**
 * Models with a tenantId column that the tenant-scoped client leaves alone,
 * and why (reviewed 2026-11-15). Every other one must be in TENANT_MODELS, so
 * a new tenant table (member_permissions, ADR-024 §3) is scoped from the start.
 */
const PLATFORM_MODELS_WITH_TENANT_ID: Record<string, string> = {
  RefreshToken: "a user's session; the tenant is the one the token was issued for",
  ErrorEvent: 'platform error monitor; the tenant is context of the fault (nullable)',
  TenantDatabase: 'tenant database routing metadata belongs to the control plane',
  UserTenant: 'the platform index of a user’s tenant memberships',
  PlatformNotification: 'platform signup outbox rows are stored in the control database',
  TenantModule: 'tenant module access policy belongs to the control plane',
};

/** Models of schema.prisma that declare a tenantId field. */
function modelsWithTenantId(): string[] {
  const schema = readFileSync(path.join(API_DIR, 'prisma', 'schema.prisma'), 'utf8');
  return [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].filter((m) => /^\s+tenantId\s/m.test(m[2])).map((m) => m[1]);
}

/**
 * Files allowed to use systemPrisma, and why (reviewed 2026-11-13). Adding a
 * file here is a review decision: say why the tenant-scoped client cannot do.
 */
const SYSTEM_PRISMA: Record<string, string> = {
  'src/common/audit/audit.service.ts': 'audit rows span tenants and platform events (tenant_id nullable)',
  'src/common/guards/auth.guard.ts': 'resolves the signed-in user before any tenant is known',
  'src/common/guards/tenant.guard.ts': "reads the user's membership and the tenant's status to set the tenant",
  'src/health/health.controller.ts': 'readiness probe: one platform row written and rolled back, no tenant data',
  'src/common/plan-limits/plan-limits.service.ts': 'the tenant row is locked in its tenant transaction; Plan is a control-plane model',
  'src/jobs/backup/backup.service.ts': 'whole-database backup (migrations list, server version)',
  'src/jobs/backup/backup-verify.service.ts': 'tenant and pool database registry is control-plane routing metadata',
  'src/jobs/backup/backup-restore-tenant.service.ts': 'tenant state and restore audit rows are control-plane data',
  'src/jobs/error-digest.service.ts': 'platform error table across tenants',
  'src/jobs/integrity-check.service.ts': 'read-only orphan and collation checks across tenants (DB-15, DB-18)',
  'src/jobs/platform-admin-grant.service.ts': 'users are platform-wide',
  'src/jobs/password-reset.service.ts': 'users and refresh tokens are platform-wide (CLI reset, ADR-012)',
  'src/jobs/preflight.service.ts': 'server checks: version, migrations, plans, admins, settings',
  'src/jobs/purge-expired.service.ts': 'expired idempotency keys and refresh tokens across tenants (DB-12)',
  'src/jobs/notification-send.service.ts': 'platform notification outbox delivery uses the control database',
  'src/jobs/tenant-purge.service.ts': "deletes one tenant's rows; every statement filters on tenant_id",
  'src/jobs/tenant-status.service.ts': 'subscription lifecycle across tenants',
  'src/platform/admin/admin.service.ts': 'platform console (platform admins only)',
  'src/platform/admin/notification-settings.service.ts': 'platform notification settings and audit rows are control-plane data',
  'src/platform/auth/auth.service.ts': 'sign-in and registration happen before a tenant is chosen',
  'src/platform/auth/token.service.ts': 'refresh tokens belong to users, not tenants',
  'src/platform/export/tenant-export.service.ts': "reads the CLS tenant's own row of the platform tenants table",
  'src/platform/monitoring/error-events.service.ts': 'platform error table across tenants',
  'src/platform/monitoring/monitoring.service.ts': 'platform error table (platform admins only)',
  'src/platform/users/invitations.service.ts': "the caller's own invitations across tenants; every query filters on the caller's userId",
  'src/platform/users/users.service.ts': 'users and invitations are platform-wide; memberships are filtered by the tenant',
  'src/platform/tenancy/database-provisioner.service.ts': 'tenant database metadata and pool claims are control-plane records',
  'src/prisma/tenant-fanout.ts': 'tenant database routing metadata belongs to the control plane',
  'src/platform/tenancy/tenant-db-pool.service.ts': 'owner-managed database capacity is stored in the control plane',
  'src/platform/tenancy/tenant-migration.service.ts': 'migration state and database URLs are control-plane metadata',
  'src/platform/tenancy/tenant-mirror.service.ts': 'control records are copied into isolated tenant databases',
  'src/platform/tenancy/tenant-provisioning.service.ts': 'registration and provisioning state are committed in the control plane',
};

const JUSTIFIED = /systemPrisma|system client|unrestricted|cross-tenant|across tenants|platform-wide|ADR-045: control database by design/i;

/** Files with raw SQL that is not a literal template and whose scope was reviewed. */
const REVIEWED_RAW_SQL: Record<string, string> = {
  'src/platform/einvoice/einvoice-worker.service.ts':
    'outbox maintenance and the atomic claim span tenants; each claimed row is then sent inside its own tenant context',
  'src/platform/shared/code-sequence.service.ts':
    'table identifiers are selected from CODE_TABLES, and both dynamic queries filter by tenant_id',
};

/** DTO fields named tenantId that are allowed, and why. */
const TENANT_ID_FIELDS: Record<string, string> = {
  'src/platform/auth/dto/auth.dto.ts': "login / switch: one of the user's own memberships, checked by the service",
};

describe('Tenant isolation — static guards (ADR-010 §10.4)', () => {
  const files = sourceFiles();
  const tables = tenantTables();

  it('knows the tenant tables', () => {
    expect(tables.size).toBeGreaterThan(40);
    for (const t of [
      'journal_entries',
      'journal_lines',
      'stock_movements',
      'sales_invoices',
      'parties',
      'attachments',
      'membership_branches',
      'member_permissions',
      'cost_centers',
      'journal_voucher_kinds',
    ]) {
      expect(tables.has(t)).toBe(true);
    }
  });

  it('scopes every model with a tenantId, but the reviewed platform ones', () => {
    const unscoped = modelsWithTenantId().filter(
      (m) => !(TENANT_MODELS as readonly string[]).includes(m) && !(m in PLATFORM_MODELS_WITH_TENANT_ID),
    );
    expect(unscoped).toEqual([]); // new models are tenant-scoped or listed as reviewed control-plane exceptions
    expect(Object.keys(PLATFORM_MODELS_WITH_TENANT_ID).filter((m) => !modelsWithTenantId().includes(m))).toEqual([]);
  });

  it('every raw SQL on a tenant table filters on tenant_id', () => {
    const leaks: string[] = [];
    const unparsed: string[] = [];
    let checked = 0;
    for (const f of files) {
      const source = read(f);
      const queries = rawSql(source);
      // Every call is read: a query the scanner skipped would pass unchecked.
      if (queries.length !== (source.match(RAW_CALL) ?? []).length) unparsed.push(f);
      for (const q of queries) {
        if (!q.literal) {
          leaks.push(`${f}:${q.line} (SQL is not a literal: cannot be checked)`);
          continue;
        }
        const touched = [...tables].filter((t) => new RegExp(`\\b${t}\\b`).test(q.sql));
        if (touched.length === 0) continue;
        checked += 1;
        if (!/\btenant_id\b/.test(q.sql)) leaks.push(`${f}:${q.line} (${touched.join(', ')})`);
      }
    }
    expect(unparsed).toEqual([]);
    expect(checked).toBeGreaterThan(15); // the scanner still finds the queries
    expect(leaks.filter((l) => !(l.split(':')[0] in REVIEWED_RAW_SQL))).toEqual([]);
    // An exception that no longer needs it is removed from the list.
    expect(Object.keys(REVIEWED_RAW_SQL).filter((f) => !leaks.some((l) => l.startsWith(`${f}:`)))).toEqual([]);
  });

  it('finds the unrestricted client under any name', () => {
    const svc = (body: string) => `class X { constructor(private readonly db: PrismaService) {} m() { ${body} } }`;
    expect(usesSystemPrisma(svc('return this.db.client.party.findMany();'))).toBe(true);
    expect(usesSystemPrisma(svc('const { client } = this.db; return client;'))).toBe(true);
    expect(usesSystemPrisma(svc("return this.db['client'];"))).toBe(true);
    expect(usesSystemPrisma(svc('return this.db.control().party.findMany();'))).toBe(true);
    expect(usesSystemPrisma(svc('return this.db.forTenant(t).party.findMany();'))).toBe(false);
  });

  it('systemPrisma only in reviewed files, each saying why', () => {
    const using = files.filter((f) => usesSystemPrisma(read(f)));
    expect(using.filter((f) => !(f in SYSTEM_PRISMA))).toEqual([]); // new: review and list it
    expect(Object.keys(SYSTEM_PRISMA).filter((f) => !using.includes(f))).toEqual([]); // stale entries
    expect(using.filter((f) => !JUSTIFIED.test(read(f)))).toEqual([]);
  });

  it('no DTO takes a tenantId, but sign-in among the user\'s own memberships', () => {
    const fields = files
      // Request DTOs only: a response DTO (*-response.dto.ts) describes output, where rows already carry their tenantId.
      .filter((f) => /\/dto\//.test(f) && !f.endsWith('-response.dto.ts') && /^\s+tenantId[?!]?:/m.test(read(f)))
      .filter((f) => !(f in TENANT_ID_FIELDS));
    expect(fields).toEqual([]);
  });

  it('no route reads tenantId from the path, query or body', () => {
    const params = files.filter((f) => /@(Param|Query|Body)\(\s*['"]tenantId['"]/.test(read(f)));
    expect(params).toEqual([]);
  });
});
