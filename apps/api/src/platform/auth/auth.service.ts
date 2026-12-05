import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContext } from '../../common/cls/cls.types.js';
import { DEFAULT_TENANT_MODULES, effectiveTenantModules } from '../../common/tenant-modules.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { DomainError } from '../../common/errors/domain.error.js';
import type { Env } from '../../common/config/env.validation.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { effectiveMemberPermissions } from '../../common/permissions/member-permissions.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChartProvisioningService } from '../accounting/chart-provisioning.service.js';
import { ChangePasswordDto, LoginDto, RegisterDto, SwitchTenantDto } from './dto/auth.dto.js';
import { LoginLockoutService } from './login-lockout.service.js';
import { PasswordService } from './password.service.js';
import { hashToken, TokenService } from './token.service.js';
import { TenantProvisioningService } from '../tenancy/tenant-provisioning.service.js';
import { TenantMirrorService } from '../tenancy/tenant-mirror.service.js';
import { SignupNotificationService } from '../notifications/signup-notification.service.js';

interface AuthMembership {
  id: bigint;
  tenantId: bigint;
  userId: bigint;
  status: string;
  roleId: bigint;
  customRoleId: bigint | null;
  defaultBranchId: bigint | null;
  role: { code: string; nameAr: string; nameEn: string | null };
  tenant: {
    id: bigint;
    name: string;
    status: string;
    plan: { code: string; nameAr: string; nameEn: string | null } | null;
  };
}

export interface AuthMeta {
  userAgent?: string;
  ip?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly provisioning: ChartProvisioningService,
    private readonly config: ConfigService<Env, true>,
    private readonly lockout: LoginLockoutService,
    private readonly tenantProvisioning: TenantProvisioningService,
    private readonly mirrors: TenantMirrorService,
    private readonly signupNotifications: SignupNotificationService,
  ) {}

  /**
   * Argon2 hash of random bytes, computed once. An unknown email is verified
   * against it, so a missing account costs the same time as a wrong password (PLAT-16).
   */
  private dummyHash: Promise<string> | null = null;

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.passwords.hash(randomBytes(32).toString('base64url'));
    return this.dummyHash;
  }

  /**
   * Self-registration: creates tenant + company + owner user + membership +
   * main branch and, unless approval is required, a trial subscription in one transaction
   * (docs/BUILD_PLAN.md §13.4 / Phase 1).
   */
  async register(dto: RegisterDto, meta: AuthMeta) {
    if (this.prisma.tenancyMode === 'isolated') {
      const passwordHash = await this.passwords.hash(dto.password);
      const registration = await this.tenantProvisioning.registerIsolated(dto, meta, passwordHash);
      return this.issueSession(registration.userId, registration.email, registration.tenantId, meta);
    }
    const passwordHash = await this.passwords.hash(dto.password);
    const approvalRequired = this.config.get('SIGNUP_APPROVAL', { infer: true });

    const result = await this.prisma.control().$transaction(async (tx) => {
      // systemPrisma inside tx: registration creates the tenant itself, so no
      // tenant context exists yet — all rows are written with explicit ids.
      const plan = await tx.plan.findFirst({ where: { code: 'TRIAL', isActive: true } });
      const ownerRole = await tx.role.findUnique({ where: { code: 'OWNER' } });
      const jod = await tx.currency.findUnique({ where: { code: 'JOD' } });
      if (!plan || !ownerRole) {
        throw new DomainError(ErrorCode.INTERNAL, 'System is not seeded (plan/roles missing)');
      }

      const existing = await tx.user.findUnique({ where: { email: dto.email } });
      if (existing) {
        throw new DomainError(ErrorCode.CONFLICT, 'Email is already registered');
      }

      const today = new Date();
      const trialEnds = approvalRequired
        ? null
        : new Date(Date.now() + this.config.get('TRIAL_DAYS', { infer: true }) * 24 * 60 * 60 * 1000);

      const user = await tx.user.create({
        data: {
          email: dto.email,
          passwordHash,
          fullName: dto.ownerName,
          locale: dto.locale ?? 'ar',
        },
      });
      const tenant = await tx.tenant.create({
        data: {
          name: dto.tenantName,
          status: approvalRequired ? 'PENDING_APPROVAL' : 'TRIAL',
          statusChangedAt: today,
          planId: plan.id,
          trialEndsAt: trialEnds,
        },
      });
      if (!approvalRequired) {
        await tx.tenantModule.createMany({
          data: DEFAULT_TENANT_MODULES.map((module) => ({ tenantId: tenant.id, module })),
        });
      }
      const company = await tx.company.create({
        data: {
          tenantId: tenant.id,
          legalNameAr: dto.companyNameAr ?? dto.tenantName,
          baseCurrencyId: jod?.id ?? null,
        },
      });
      const branch = await tx.branch.create({
        data: {
          tenantId: tenant.id,
          companyId: company.id,
          code: 'MAIN',
          nameAr: 'الفرع الرئيسي',
        },
      });
      await tx.tenantMembership.create({
        data: {
          tenantId: tenant.id,
          userId: user.id,
          roleId: ownerRole.id,
          status: 'ACTIVE',
          defaultBranchId: branch.id,
        },
      });
      await tx.userTenant.createMany({
        data: [{ userId: user.id, tenantId: tenant.id }],
        skipDuplicates: true,
      });
      if (trialEnds) {
        await tx.subscription.create({
          data: {
            tenantId: tenant.id,
            planId: plan.id,
            periodStart: today,
            periodEnd: trialEnds,
            status: 'ACTIVE',
            notes: 'Trial period',
          },
        });
      }

      // Phase 2: default chart of accounts + mappings + lookup defaults.
      await this.provisioning.provision(tx, tenant.id, company.id, user.id);

      await this.signupNotifications.enqueue(tx, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        companyName: company.legalNameAr,
        ownerName: user.fullName,
        ownerEmail: user.email,
        status: tenant.status,
        createdAt: tenant.createdAt,
      });

      return { user, tenant, company, branch };
    });

    if (result.tenant.status === 'PENDING_APPROVAL') {
      await this.tenantProvisioning.alertPendingApproval(result.tenant.name, result.user.email);
    }

    // Seed CLS so the audit row carries tenant/user context.
    const cls = ClsServiceManager.getClsService<RequestContext>();
    cls.set('tenantId', result.tenant.id);
    cls.set('userId', result.user.id);
    await this.audit.log({
      action: 'auth.register',
      entityType: 'tenant',
      entityId: result.tenant.id,
      after: { email: dto.email, tenantName: dto.tenantName },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return this.issueSession(result.user.id, result.user.email, result.tenant.id, meta);
  }

  async login(dto: LoginDto, meta: AuthMeta) {
    // Checked and counted before any lookup or argon2, in one synchronous step,
    // for known and unknown emails alike (owner decision): parallel guesses
    // cannot all pass while the first is being verified. A correct password
    // clears the count below.
    const { retryAfterMs: wait, delayMs } = this.lockout.attempt(dto.email);
    if (wait > 0) {
      // Not audited per attempt: an attacker on many addresses would turn the delay
      // into one audit row per request. The failure that starts the delay is audited.
      throw new DomainError(
        ErrorCode.LOGIN_LOCKED,
        'Too many failed sign-ins for this email; try again later',
        { retryAfterSeconds: Math.ceil(wait / 1000) },
      );
    }

    // systemPrisma: login precedes any tenant context.
    const user = await this.prisma.control().user.findUnique({
      where: { email: dto.email },
    });

    // PLAT-16: an unknown email is verified too, so both paths cost the same.
    const matches = await this.passwords.verify(
      user?.passwordHash ?? (await this.getDummyHash()),
      dto.password,
    );
    // An inactive user fails exactly like a wrong password.
    const valid = user !== null && user.isActive && matches;
    if (!user || !valid) {
      // Already counted by attempt(); delayMs is the delay this failure started.
      await this.audit.log({
        action: delayMs > 0 ? 'auth.login_locked' : 'auth.login_failed',
        entityType: 'user',
        entityId: user?.id,
        after: delayMs > 0 ? { email: dto.email, lockedForSeconds: Math.ceil(delayMs / 1000) } : { email: dto.email },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      throw new DomainError(ErrorCode.UNAUTHORIZED, 'Invalid email or password');
    }
    this.lockout.succeed(dto.email);

    const { memberships, unavailable } = await this.membershipsForUser(user.id, ['ACTIVE', 'INVITED']);
    const active = memberships.filter((m) => m.status === 'ACTIVE');
    const pendingInvitations = memberships.filter((m) => m.status === 'INVITED').length;
    const wantedTenant = dto.tenantId ? BigInt(dto.tenantId) : null;
    if (wantedTenant !== null && unavailable.has(wantedTenant)) {
      throw new DomainError(ErrorCode.TENANT_MAINTENANCE, 'Tenant database is unavailable');
    }
    const membership = wantedTenant
      ? active.find((m) => m.tenantId === wantedTenant)
      : active[0];
    if (!membership && wantedTenant === null && unavailable.size > 0) {
      throw new DomainError(ErrorCode.TENANT_MAINTENANCE, 'Tenant database is unavailable');
    }
    // Only invitations are waiting: sign in without a company, so the user can
    // see and accept them (GET /me/invitations).
    const withoutTenant = !membership && !wantedTenant && pendingInvitations > 0;
    if (!membership && !withoutTenant) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'No active membership for this tenant');
    }

    await this.prisma.control().user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    if (membership) await this.mirrors.syncUserForTenant(user.id, membership.tenantId);

    const cls = ClsServiceManager.getClsService<RequestContext>();
    if (membership) cls.set('tenantId', membership.tenantId);
    cls.set('userId', user.id);
    await this.audit.log({
      action: 'auth.login',
      entityType: 'user',
      entityId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return this.issueSession(user.id, user.email, membership?.tenantId ?? null, meta, {
      tenants: active.map((m) => ({
        tenantId: m.tenantId.toString(),
        name: m.tenant.name,
        status: m.tenant.status,
      })),
      pendingInvitations,
    });
  }

  async refresh(rawToken: string | undefined, meta: AuthMeta) {
    if (!rawToken) {
      throw new DomainError(ErrorCode.UNAUTHORIZED, 'Missing refresh token');
    }
    const rotated = await this.tokens.rotateRefreshToken(rawToken, meta);
    if (!rotated) {
      throw new DomainError(ErrorCode.UNAUTHORIZED, 'Invalid or expired refresh token');
    }
    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      user: { id: rotated.userId, email: rotated.email },
    };
  }

  /**
   * Changes the signed-in user's own password (ADR-012). Ends the user's other
   * sessions: every refresh token outside the caller's own family is revoked,
   * so the session that made the change stays signed in.
   */
  async changePassword(
    userId: bigint,
    dto: ChangePasswordDto,
    rawRefreshCookie: string | undefined,
  ): Promise<void> {
    // systemPrisma: users and refresh_tokens are platform-wide tables.
    const user = await this.prisma.control().user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });
    if (!user) throw new DomainError(ErrorCode.UNAUTHORIZED, 'User not found');

    const matches = await this.passwords.verify(user.passwordHash, dto.currentPassword);
    if (!matches) {
      throw new DomainError(ErrorCode.INVALID_CURRENT_PASSWORD, 'Current password is incorrect');
    }
    if (dto.newPassword === dto.currentPassword) {
      throw new DomainError(ErrorCode.VALIDATION, 'The new password must differ from the current one');
    }

    const newHash = await this.passwords.hash(dto.newPassword);
    const now = new Date();

    await this.prisma.control().$transaction(async (tx) => {
      // The family of the refresh cookie that made this request: that session stays signed in.
      const current = rawRefreshCookie
        ? await tx.refreshToken.findFirst({
            where: { tokenHash: hashToken(rawRefreshCookie), userId },
            select: { familyId: true },
          })
        : null;

      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: newHash,
          mustChangePassword: false,
          passwordChangedAt: now,
        },
      });
      const revoked = await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
          ...(current ? { familyId: { not: current.familyId } } : {}),
        },
        data: { revokedAt: now },
      });
      await tx.auditLog.create({
        data: {
          tenantId: null,
          userId,
          action: 'auth.password_change',
          entityType: 'user',
          entityId: userId.toString(),
          afterJson: { otherSessionsRevoked: revoked.count },
        },
      });
    });
    await this.mirrors.syncUserForLinkedTenants(userId);
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (rawToken) await this.tokens.revokeToken(rawToken);
  }

  /** Ends every session of the caller on every device (PLAT-22). Returns the revoked count. */
  async logoutAll(userId: bigint, meta: AuthMeta): Promise<number> {
    const revoked = await this.tokens.revokeAllForUser(userId);
    await this.audit.log({
      action: 'auth.logout_all',
      entityType: 'user',
      entityId: userId,
      after: { sessionsRevoked: revoked },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return revoked;
  }

  async switchTenant(dto: SwitchTenantDto, meta: AuthMeta) {
    const cls = ClsServiceManager.getClsService<RequestContext>();
    const userId = cls.get('userId');
    if (!userId) throw new DomainError(ErrorCode.UNAUTHORIZED, 'Not authenticated');
    const tenantId = BigInt(dto.tenantId);

    const resolution = await this.membershipsForUser(userId, ['ACTIVE']);
    if (resolution.unavailable.has(tenantId)) {
      throw new DomainError(ErrorCode.TENANT_MAINTENANCE, 'Tenant database is unavailable');
    }
    const membership = resolution.memberships.find((m) => m.tenantId === tenantId);
    if (!membership) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'No active membership for this tenant');
    }
    const user = await this.prisma.control().user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user) throw new DomainError(ErrorCode.UNAUTHORIZED, 'User not found');

    const tokens = await this.issueSession(userId, user.email, tenantId, meta);
    cls.set('tenantId', tenantId);
    // PLAT-22: switching company ends the session it leaves.
    const previousFamily = cls.get('familyId');
    if (previousFamily) await this.tokens.revokeFamily(previousFamily, userId);
    await this.audit.log({
      action: 'auth.switch_tenant',
      entityType: 'tenant',
      entityId: tenantId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return tokens;
  }

  async me(companyHeader?: string) {
    const cls = ClsServiceManager.getClsService<RequestContext>();
    const userId = cls.get('userId');
    const tenantId = cls.get('tenantId');
    if (!userId) throw new DomainError(ErrorCode.UNAUTHORIZED, 'Not authenticated');

    const [user, membershipResult] = await Promise.all([
      // systemPrisma: users is platform-global; membership scoping done manually.
      this.prisma.control().user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          fullName: true,
          locale: true,
          isPlatformAdmin: true,
          mustChangePassword: true,
        },
      }),
      this.membershipsForUser(userId, ['ACTIVE', 'INVITED']),
    ]);
    if (!user) throw new DomainError(ErrorCode.UNAUTHORIZED, 'User not found');
    const memberships = membershipResult.memberships.filter((m) => m.status === 'ACTIVE');
    const pendingInvitations = membershipResult.memberships.filter((m) => m.status === 'INVITED').length;

    const current = memberships.find((m) => m.tenantId === tenantId) ?? null;
    const tenantModules = current
      ? await this.prisma.control().tenantModule.findMany({
          where: { tenantId: current.tenantId },
          select: { module: true },
        })
      : [];
    // Branches this member may switch between (ADR-003): assigned ones, or all
    // active branches when none are assigned. Tenant-scoped client.
    let branches: { id: string; code: string; nameAr: string; nameEn: string | null }[] = [];
    let permissions: string[] = [];
    let approvalLimit: string | null = null;
    let allBranches = true;
    let companies: { id: string; legalNameAr: string; legalNameEn: string | null }[] = [];
    let companyId: string | null = null;
    if (current) {
      const db = this.prisma.forTenant(current.tenantId);
      // ADR-040: the companies this member may switch between, as CompanyGuard allows them.
      const [activeCompanies, assignedCompanies] = await Promise.all([
        db.company.findMany({
          where: { isActive: true },
          orderBy: { id: 'asc' },
          select: { id: true, legalNameAr: true, legalNameEn: true },
        }),
        current.role.code === 'OWNER'
          ? Promise.resolve([])
          : db.membershipCompany.findMany({ where: { membershipId: current.id }, select: { companyId: true } }),
      ]);
      const restricted = new Set(assignedCompanies.map((a) => a.companyId));
      const allowedCompanies = activeCompanies.filter((c) => restricted.size === 0 || restricted.has(c.id));
      const picked =
        allowedCompanies.find((c) => companyHeader !== undefined && c.id.toString() === companyHeader) ??
        allowedCompanies[0];
      companies = allowedCompanies.map((c) => ({ ...c, id: c.id.toString() }));
      companyId = picked?.id.toString() ?? null;
      const [assigned, active, granted, extra] = await Promise.all([
        db.membershipBranch.findMany({
          where: { membershipId: current.id, branch: { companyId: picked?.id ?? BigInt(0) } },
          select: { branchId: true },
        }),
        db.branch.findMany({
          where: { isActive: true, companyId: picked?.id ?? BigInt(0) },
          select: { id: true, code: true, nameAr: true, nameEn: true },
          orderBy: { code: 'asc' },
        }),
        // systemPrisma: role_permissions is the global role catalog (no tenant_id).
        // Scoped by `current`, the ACTIVE membership in the token's tenant: the
        // same row TenantGuard loads permissions from, so the web shows exactly
        // what the guards enforce in this tenant.
        // A tenant role (ADR-038) replaces the system role's permissions, as in TenantGuard.
        current.customRoleId && current.role.code !== 'OWNER'
          ? db.tenantRolePermission.findMany({
              where: { tenantRoleId: current.customRoleId },
              select: { permissionCode: true },
            })
          : this.prisma.control().rolePermission.findMany({
              where: { roleId: current.roleId },
              select: { permissionCode: true },
            }),
        // The member's purchase permissions (ADR-024 §3.4), tenant-scoped client.
        db.memberPermission.findMany({
          where: { membershipId: current.id },
          select: { permissionCode: true, amountLimit: true },
        }),
      ]);
      // The same union TenantGuard builds, so the web shows what the guards enforce.
      const member = effectiveMemberPermissions(current.role.code, extra);
      permissions = [...new Set([...granted.map((p) => p.permissionCode), ...member.codes])].sort();
      approvalLimit = member.approvalLimit;
      const allowed = new Set(assigned.map((a) => a.branchId));
      allBranches = allowed.size === 0;
      branches = active
        .filter((b) => allowed.size === 0 || allowed.has(b.id))
        .map((b) => ({ id: b.id.toString(), code: b.code, nameAr: b.nameAr, nameEn: b.nameEn }));
    }
    return {
      user,
      /** Companies this user was invited to and has not accepted yet. */
      pendingInvitations,
      tenants: memberships.map((m) => ({
        tenantId: m.tenantId.toString(),
        tenantName: m.tenant.name,
        status: m.tenant.status,
        roleCode: m.role.code,
        roleNameAr: m.role.nameAr,
        roleNameEn: m.role.nameEn,
        isCurrent: m.tenantId === tenantId,
      })),
      currentTenant: current
        ? {
            tenantId: current.tenant.id.toString(),
            name: current.tenant.name,
            status: current.tenant.status,
            plan: current.tenant.plan,
            modules: effectiveTenantModules(tenantModules.map((row) => row.module)),
          }
        : null,
      currentMembership: current
        ? {
            membershipId: current.id.toString(),
            roleCode: current.role.code,
            /** Permission codes of this role in this tenant (common/permissions), for the web to hide what it cannot use. */
            permissions,
            /** purchase.approve limit (ADR-024 §3.3): a 3-decimal string, or null for no limit. */
            approvalLimit,
            defaultBranchId: current.defaultBranchId?.toString() ?? null,
            branches,
            /** No assigned branch: may open the company-wide reports (ADR-003 §13–§14). */
            allBranches,
            /** ADR-040: the companies this member may use, and the one this request resolved to. */
            companies,
            companyId,
          }
        : null,
    };
  }

  async myTenants() {
    const cls = ClsServiceManager.getClsService<RequestContext>();
    const userId = cls.get('userId');
    if (!userId) throw new DomainError(ErrorCode.UNAUTHORIZED, 'Not authenticated');

    const { memberships } = await this.membershipsForUser(userId, ['ACTIVE']);
    return memberships.map((m) => ({
      tenantId: m.tenant.id.toString(),
      name: m.tenant.name,
      status: m.tenant.status,
      roleCode: m.role.code,
    }));
  }

  private async membershipsForUser(
    userId: bigint,
    statuses: ('ACTIVE' | 'INVITED')[],
  ): Promise<{ memberships: AuthMembership[]; unavailable: Set<bigint> }> {
    const control = this.prisma.control();
    const links = await control.userTenant.findMany({
      where: { userId },
      select: { tenantId: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { tenantId: 'asc' }],
    });
    const unavailable = new Set<bigint>();
    const rows: Omit<AuthMembership, 'tenant' | 'role'>[] = [];
    for (const { tenantId } of links) {
      try {
        await this.prisma.router.resolve(tenantId);
      } catch (error) {
        if (
          error instanceof DomainError &&
          (error.code === ErrorCode.TENANT_MAINTENANCE || error.code === ErrorCode.TENANT_DB_NOT_FOUND)
        ) {
          unavailable.add(tenantId);
          continue;
        }
        throw error;
      }
      rows.push(
        ...(await this.prisma.forTenant(tenantId).tenantMembership.findMany({
          where: { userId, status: { in: statuses } },
          select: {
            id: true,
            tenantId: true,
            userId: true,
            status: true,
            roleId: true,
            customRoleId: true,
            defaultBranchId: true,
          },
          orderBy: { id: 'asc' },
        })),
      );
    }
    if (this.prisma.tenancyMode !== 'isolated') rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (rows.length === 0) return { memberships: [], unavailable };

    const [tenants, roles] = await Promise.all([
      control.tenant.findMany({
        where: { id: { in: [...new Set(rows.map((m) => m.tenantId))] } },
        select: {
          id: true,
          name: true,
          status: true,
          plan: { select: { code: true, nameAr: true, nameEn: true } },
        },
      }),
      control.role.findMany({
        where: { id: { in: [...new Set(rows.map((m) => m.roleId))] } },
        select: { id: true, code: true, nameAr: true, nameEn: true },
      }),
    ]);
    const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));
    const roleById = new Map(roles.map((role) => [role.id, role]));
    const memberships = rows.map((membership) => {
      const tenant = tenantById.get(membership.tenantId);
      const role = roleById.get(membership.roleId);
      if (!tenant || !role) throw new DomainError(ErrorCode.INTERNAL, 'Tenant membership references missing control data');
      return { ...membership, tenant, role };
    });
    return { memberships, unavailable };
  }

  private async issueSession(
    userId: bigint,
    email: string,
    tenantId: bigint | null,
    meta: AuthMeta,
    extra: Record<string, unknown> = {},
  ) {
    const tokens = await this.tokens.issueTokens(userId, tenantId, email, meta);
    return { ...tokens, ...extra };
  }
}
