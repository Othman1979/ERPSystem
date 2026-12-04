import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import mariadb, { type Pool } from 'mariadb';
import request from 'supertest';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { openSecret, sealSecret } from '../../src/common/crypto/secret-box.js';
import { PasswordService } from '../../src/platform/auth/password.service.js';
import { expectedSchemaVersion } from '../../src/prisma/schema-version.js';

const API_DIR = path.resolve(import.meta.dirname, '..', '..');
const RUN = randomUUID().replaceAll('-', '').slice(0, 8);
const API_PORT = 5200 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${API_PORT}`;
const SECRET_KEY = Buffer.alloc(32, 43).toString('base64');
const PASSWORD = 'isolated-test-password-123';
const CONTROL_DB = `erp_t_test${RUN}_control`;
const TENANT_PREFIX = `erp_t_test${RUN}_`;
const newInviteEmail = `invite-new-${RUN}@test.dev`;

type TestDatabase = { client: PrismaClient; pool: Pool };

let server: ChildProcess | undefined;
let adminPool: Pool | undefined;
let control: TestDatabase | undefined;
const tenantDbs: Array<{ name: string; user: string; client: PrismaClient; pool: Pool }> = [];
const extraDbs: string[] = [];
const createdUsers = new Set<string>();
let ownerTokens: string[] = [];
const ownerTenantIds: string[] = [];
const ownerEmails: string[] = ['A', 'B'].map((suffix) => `provision-${suffix}-${RUN}@test.dev`);
let itemCodes: string[] = [];

function connectionUrl(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function prismaFor(url: string): TestDatabase {
  const parsed = new URL(url);
  const pool = mariadb.createPool({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.slice(1),
    connectionLimit: 2,
    connectTimeout: 10_000,
    collation: 'UTF8MB4_UNICODE_CI',
    initSql: ['SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci'],
  });
  return { client: new PrismaClient({ adapter: new PrismaMariaDb(pool) }), pool };
}

function migrateControl(url: string): void {
  const env = { ...process.env, DATABASE_URL: url };
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: API_DIR, env, stdio: 'inherit' });
  execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], { cwd: API_DIR, env, stdio: 'inherit' });
}

function migrateDatabase(url: string): void {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'inherit',
  });
}

async function startApi(
  provisioner: 'create' | 'pool',
  mailerConfigured = true,
  signupApproval = 'false',
): Promise<void> {
  const adminUrl = process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!;
  const admin = new URL(adminUrl);
  const controlUrl = connectionUrl(adminUrl, CONTROL_DB);
  server = spawn('node', ['dist/main.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      DATABASE_URL: controlUrl,
      TENANCY_MODE: 'isolated',
      DB_PROVISIONER: provisioner,
      TENANT_DB_ADMIN_URL: adminUrl,
      TENANT_DB_HOST: admin.hostname,
      TENANT_DB_NAME_PREFIX: TENANT_PREFIX,
      TENANT_DB_USER_HOST: '%',
      TENANT_DB_POOL_LOW_WATER: '0',
      TENANT_DB_SECRET_KEY: SECRET_KEY,
      TENANT_DB_STATE_TTL_MS: '1',
      SIGNUP_APPROVAL: signupApproval,
      API_PORT: String(API_PORT),
      NODE_ENV: 'test',
      EINVOICE_WORKER: 'off',
      BREVO_API_KEY: mailerConfigured ? 'e2e-brevo-key' : '',
      NOTIFY_FROM_EMAIL: mailerConfigured ? 'notify@test.dev' : '',
      NOTIFY_FROM_NAME: 'E2E ERP',
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=${path.join(API_DIR, 'test/e2e/support/brevo-fetch-stub.mjs')}`,
      ]
        .filter(Boolean)
        .join(' '),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (data) => process.stderr.write(`[provisioning-api] ${data}`));
  await waitForHealth();
}

async function stopApi(): Promise<void> {
  if (!server) return;
  server.kill('SIGTERM');
  await once(server, 'exit').catch(() => undefined);
  server = undefined;
}

function runJob(args: string[], provisioner: 'create' | 'pool', extraEnv: Record<string, string> = {}): string {
  const adminUrl = process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!;
  const admin = new URL(adminUrl);
  return execFileSync('node', ['dist/jobs/cli.js', ...args], {
    cwd: API_DIR,
    env: {
      ...process.env,
      DATABASE_URL: connectionUrl(adminUrl, CONTROL_DB),
      TENANCY_MODE: 'isolated',
      DB_PROVISIONER: provisioner,
      TENANT_DB_ADMIN_URL: adminUrl,
      TENANT_DB_HOST: admin.hostname,
      TENANT_DB_NAME_PREFIX: TENANT_PREFIX,
      TENANT_DB_SECRET_KEY: SECRET_KEY,
      ...extraEnv,
    },
    encoding: 'utf8',
  });
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await request(BASE).get('/api/v1/health')).status === 200) return;
    } catch {
      // The child is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Provisioning API did not become healthy');
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for provisioning e2e');
  const adminUrl = process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL;
  const admin = new URL(adminUrl);
  adminPool = mariadb.createPool({
    host: admin.hostname,
    port: admin.port ? Number(admin.port) : 3306,
    user: decodeURIComponent(admin.username),
    password: decodeURIComponent(admin.password),
    connectionLimit: 2,
  });
  await adminPool.query(`CREATE DATABASE \`${CONTROL_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const controlUrl = connectionUrl(adminUrl, CONTROL_DB);
  migrateControl(controlUrl);
  control = prismaFor(controlUrl);
  await control.client.platformSetting.create({
    data: { id: 1, signupNotifyEnabled: true, signupNotifyEmail: `platform-${RUN}@test.dev` },
  });

  await startApi('create');
}, 180_000);

afterAll(async () => {
  await stopApi();
  const registeredRows = control
    ? await control.client.tenantDatabase.findMany({
        where: { databaseName: { startsWith: TENANT_PREFIX } },
        select: { databaseName: true, dbUser: true },
      }).catch(() => [])
    : [];
  const cleanup = new Set(registeredRows.map((row) => row.databaseName));
  for (const row of tenantDbs) cleanup.add(row.name);
  for (const name of extraDbs) cleanup.add(name);
  await Promise.all(tenantDbs.map(async ({ client, pool }) => {
    await client.$disconnect();
    await pool.end();
  }));
  await control?.client.$disconnect();
  await control?.pool.end();
  if (adminPool) {
    for (const name of cleanup) {
      await adminPool.query(`DROP DATABASE IF EXISTS \`${name}\``);
    }
    for (const user of createdUsers) await adminPool.query(`DROP USER IF EXISTS '${user}'@'%'`);
    await adminPool.query(`DROP DATABASE IF EXISTS \`${CONTROL_DB}\``);
    await adminPool.end();
  }
});

describe('isolated tenant provisioning', () => {
  it('registers separate databases, creates isolated items, and keeps the password mirror unusable', async () => {
    const companyNameAr = `Company A ${RUN}`;
    const registrations = await Promise.all(
      ownerEmails.map((email, index) =>
        request(BASE).post('/api/v1/auth/register').send({
          tenantName: `Provision ${index === 0 ? 'A' : 'B'} ${RUN}`,
          ownerName: `Owner ${index === 0 ? 'A' : 'B'}`,
          companyNameAr: index === 0 ? companyNameAr : undefined,
          email,
          password: PASSWORD,
        }),
      ),
    );
    expect(registrations.map((response) => response.status)).toEqual([201, 201]);

    ownerTokens = [];
    itemCodes = [];
    for (let index = 0; index < registrations.length; index += 1) {
      const email = ownerEmails[index]!;
      const user = await control!.client.user.findUniqueOrThrow({ where: { email } });
      const login = await request(BASE).post('/api/v1/auth/login').send({
        email,
        password: PASSWORD,
        tenantId: (await control!.client.userTenant.findFirstOrThrow({ where: { userId: user.id } })).tenantId.toString(),
      });
      expect(login.status).toBe(200);
      ownerTokens[index] = login.body.accessToken as string;
      const link = await control!.client.userTenant.findFirstOrThrow({ where: { userId: user.id } });
      ownerTenantIds[index] = link.tenantId.toString();
      const moduleRows = await control!.client.tenantModule.findMany({
        where: { tenantId: link.tenantId },
        orderBy: { module: 'asc' },
        select: { module: true },
      });
      expect(moduleRows.map((row) => row.module)).toEqual(['INVENTORY', 'TRADE', 'PAYROLL']);
      const itemAccess = await request(BASE)
        .get('/api/v1/items')
        .set({ Authorization: `Bearer ${registrations[index]!.body.accessToken as string}` });
      expect(itemAccess.status).toBe(200);
      if (index === 0) {
        await control!.client.tenantModule.deleteMany({ where: { tenantId: link.tenantId } });
        const disabled = await request(BASE)
          .get('/api/v1/items')
          .set({ Authorization: `Bearer ${registrations[index]!.body.accessToken as string}` });
        expect([disabled.status, disabled.body.error.code]).toEqual([403, 'MODULE_NOT_ENABLED']);
        await control!.client.tenantModule.createMany({
          data: ['INVENTORY', 'TRADE', 'PAYROLL'].map((module) => ({
            tenantId: link.tenantId,
            module: module as 'INVENTORY' | 'TRADE' | 'PAYROLL',
          })),
        });
      }
      const database = await control!.client.tenantDatabase.findUniqueOrThrow({ where: { tenantId: link.tenantId } });
      createdUsers.add(database.dbUser);
      expect(database.state).toBe('ACTIVE');
      expect(database.databaseName).toMatch(new RegExp(`^${TENANT_PREFIX}`));
      expect(database.schemaVersion).not.toBeNull();
      const tenantUrl = new URL(connectionUrl(process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!, database.databaseName));
      tenantUrl.hostname = database.host;
      tenantUrl.port = String(database.port);
      tenantUrl.username = database.dbUser;
      tenantUrl.password = openSecret(database.passwordSealed, SECRET_KEY);
      const tenantDb = prismaFor(tenantUrl.toString());
      tenantDbs.push({ name: database.databaseName, user: database.dbUser, ...tenantDb });
      const mirroredUser = await tenantDb.client.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(mirroredUser.passwordHash).toBe('!');
      if (index === 0) {
        const company = await tenantDb.client.company.findFirstOrThrow({ where: { tenantId: link.tenantId } });
        expect(company.legalNameAr).toBe(companyNameAr);
      }

      const unit = await tenantDb.client.unit.findFirstOrThrow({ where: { tenantId: link.tenantId } });
      const created = await request(BASE)
        .post('/api/v1/items')
        .set({ Authorization: `Bearer ${registrations[index]!.body.accessToken as string}` })
        .send({ code: `ITEM-${index}-${RUN}`, nameAr: `Item ${index}`, baseUnitId: unit.id.toString() });
      expect(created.status).toBe(201);
      itemCodes.push(created.body.code as string);
    }

    expect(tenantDbs).toHaveLength(2);
    const notifications = await control!.client.platformNotification.findMany({
      where: { kind: 'SIGNUP' },
      orderBy: { tenantId: 'asc' },
    });
    expect(notifications).toHaveLength(2);
    expect(notifications.map((notification) => notification.recipient)).toEqual([
      `platform-${RUN}@test.dev`,
      `platform-${RUN}@test.dev`,
    ]);
    expect(new Set(notifications.map((notification) => notification.tenantId?.toString()))).toEqual(
      new Set(ownerTenantIds),
    );
    expect(notifications[0]!.subject).toContain('New sign-up');
    expect(notifications[0]!.textBody).toContain('Asia/Amman');
    expect(await tenantDbs[0]!.client.item.count()).toBe(1);
    expect(await tenantDbs[1]!.client.item.count()).toBe(1);
    expect(await control!.client.item.count()).toBe(0);
    const rowA = await control!.client.tenantDatabase.findFirstOrThrow({
      where: { databaseName: tenantDbs[0]!.name },
    });
    const rowB = await control!.client.tenantDatabase.findFirstOrThrow({
      where: { databaseName: tenantDbs[1]!.name },
    });
    expect(rowA.databaseName).not.toBe(rowB.databaseName);
  }, 180_000);

  it('does not enqueue a signup notification when settings are disabled', async () => {
    await control!.client.platformSetting.update({
      where: { id: 1 },
      data: { signupNotifyEnabled: false },
    });
    const email = `disabled-${RUN}@test.dev`;
    const registration = await request(BASE).post('/api/v1/auth/register').send({
      tenantName: `Disabled ${RUN}`,
      ownerName: 'Disabled Owner',
      email,
      password: PASSWORD,
    });
    expect(registration.status).toBe(201);
    const user = await control!.client.user.findUniqueOrThrow({ where: { email } });
    const link = await control!.client.userTenant.findFirstOrThrow({ where: { userId: user.id } });
    expect(await control!.client.platformNotification.count({ where: { tenantId: link.tenantId } })).toBe(0);
  }, 180_000);

  it('protects notification settings and reports provider test-send outcomes', async () => {
    await control!.client.user.update({
      where: { email: ownerEmails[0]! },
      data: { isPlatformAdmin: true },
    });
    const adminLogin = await request(BASE).post('/api/v1/auth/login').send({
      email: ownerEmails[0],
      password: PASSWORD,
      tenantId: ownerTenantIds[0],
    });
    expect(adminLogin.status).toBe(200);
    const admin = { Authorization: `Bearer ${adminLogin.body.accessToken as string}` };
    const owner = { Authorization: `Bearer ${ownerTokens[1]}` };

    expect((await request(BASE).get('/api/v1/admin/notification-settings').set(admin)).status).toBe(200);
    expect((await request(BASE).get('/api/v1/admin/notification-settings').set(owner)).status).toBe(403);
    const invalid = await request(BASE).put('/api/v1/admin/notification-settings').set(admin).send({
      signupNotifyEnabled: false,
      signupNotifyEmail: 'not-an-email',
    });
    expect(invalid.status).toBe(400);
    const missingEmail = await request(BASE).put('/api/v1/admin/notification-settings').set(admin).send({
      signupNotifyEnabled: true,
      signupNotifyEmail: null,
    });
    expect([missingEmail.status, missingEmail.body.error.code]).toEqual([400, 'VALIDATION']);
    const saved = await request(BASE).put('/api/v1/admin/notification-settings').set(admin).send({
      signupNotifyEnabled: true,
      signupNotifyEmail: `platform-${RUN}@test.dev`,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ signupNotifyEnabled: true, mailerConfigured: true });
    expect(
      await control!.client.auditLog.count({
        where: { action: 'platform.notification_settings.update', entityId: '1' },
      }),
    ).toBeGreaterThan(0);

    const sent = await request(BASE).post('/api/v1/admin/notification-settings/test').set(admin).send({});
    expect([sent.status, sent.body.sent]).toEqual([200, true]);
    const failed = await request(BASE)
      .post('/api/v1/admin/notification-settings/test')
      .set(admin)
      .send({ email: 'provider-fail@test.dev' });
    expect([failed.status, failed.body.error.code, failed.body.error.details.providerStatus]).toEqual([
      502,
      'NOTIFICATION_SEND_FAILED',
      422,
    ]);
    await stopApi();
    await startApi('pool', false);
    const unconfigured = await request(BASE)
      .post('/api/v1/admin/notification-settings/test')
      .set(admin)
      .send({ email: `platform-${RUN}@test.dev` });
    expect([unconfigured.status, unconfigured.body.error.code]).toEqual([409, 'NOTIFICATION_NOT_CONFIGURED']);
    await stopApi();
    await startApi('pool');
  }, 60_000);

  it('invites a new user and an existing owner, accepts both invitations, and switches into tenant A', async () => {
    const inviteNew = await request(BASE)
      .post('/api/v1/users/invite')
      .set({ Authorization: `Bearer ${ownerTokens[0]}` })
      .send({ email: newInviteEmail, roleCode: 'VIEWER' });
    expect(inviteNew.status).toBe(201);
    expect(inviteNew.body.status).toBe('INVITED');
    expect(inviteNew.body.temporaryPassword).toBeTruthy();
    expect(inviteNew.body.acceptanceCode).toBeTruthy();

    const newLogin = await request(BASE)
      .post('/api/v1/auth/login')
      .send({ email: newInviteEmail, password: inviteNew.body.temporaryPassword });
    expect(newLogin.status).toBe(200);
    const changedPassword = await request(BASE)
      .post('/api/v1/auth/change-password')
      .set({ Authorization: `Bearer ${newLogin.body.accessToken as string}` })
      .send({ currentPassword: inviteNew.body.temporaryPassword, newPassword: PASSWORD });
    expect(changedPassword.status).toBe(204);
    const acceptedLogin = await request(BASE)
      .post('/api/v1/auth/login')
      .send({ email: newInviteEmail, password: PASSWORD });
    expect(acceptedLogin.status).toBe(200);
    const newAccepted = await request(BASE)
      .post(`/api/v1/me/invitations/${inviteNew.body.membershipId}/accept`)
      .set({ Authorization: `Bearer ${acceptedLogin.body.accessToken as string}` })
      .send({ code: inviteNew.body.acceptanceCode });
    expect(newAccepted.status).toBe(200);

    const inviteExisting = await request(BASE)
      .post('/api/v1/users/invite')
      .set({ Authorization: `Bearer ${ownerTokens[0]}` })
      .send({ email: ownerEmails[1], roleCode: 'VIEWER' });
    expect(inviteExisting.status).toBe(201);
    expect(inviteExisting.body.status).toBe('INVITED');
    expect(inviteExisting.body.temporaryPassword).toBeUndefined();

    const existingInbox = await request(BASE)
      .get('/api/v1/me/invitations')
      .set({ Authorization: `Bearer ${ownerTokens[1]}` });
    expect(existingInbox.status).toBe(200);
    const existingInvitationId = `${ownerTenantIds[0]}:${inviteExisting.body.membershipId}`;
    expect(existingInbox.body.map((row: { membershipId: string }) => row.membershipId)).toContain(existingInvitationId);
    const existingAccepted = await request(BASE)
      .post(`/api/v1/me/invitations/${existingInvitationId}/accept`)
      .set({ Authorization: `Bearer ${ownerTokens[1]}` })
      .send({ code: inviteExisting.body.acceptanceCode });
    expect(existingAccepted.status).toBe(200);

    const switched = await request(BASE)
      .post('/api/v1/me/switch-tenant')
      .set({ Authorization: `Bearer ${ownerTokens[1]}` })
      .send({ tenantId: ownerTenantIds[0] });
    expect(switched.status).toBe(200);
    const visible = await request(BASE)
      .get('/api/v1/items')
      .set({ Authorization: `Bearer ${switched.body.accessToken as string}` });
    expect(visible.status).toBe(200);
    expect(visible.body.items.map((row: { code: string }) => row.code)).toContain(itemCodes[0]);
    expect(visible.body.items.map((row: { code: string }) => row.code)).not.toContain(itemCodes[1]);
  }, 90_000);

  it('migrate-all gates a behind tenant, then restores requests', async () => {
    const tenantId = BigInt(ownerTenantIds[0]!);
    await control!.client.tenantDatabase.update({
      where: { tenantId },
      data: { schemaVersion: '20200101000000_previous' },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const gated = await request(BASE)
      .get('/api/v1/items')
      .set({ Authorization: `Bearer ${ownerTokens[0]}` });
    expect([gated.status, gated.body.error.code]).toEqual([503, 'TENANT_MAINTENANCE']);

    runJob(['migrate-all', '--tenant', tenantId.toString()], 'create');
    const row = await control!.client.tenantDatabase.findUniqueOrThrow({ where: { tenantId } });
    expect([row.state, row.schemaVersion]).toEqual(['ACTIVE', expectedSchemaVersion()]);
    expect((await request(BASE).get('/api/v1/items').set({ Authorization: `Bearer ${ownerTokens[0]}` })).status).toBe(200);
  }, 120_000);

  it('resumes a step-a provisioning record and activates its owner', async () => {
    const adminUrl = process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!;
    const admin = new URL(adminUrl);
    const databaseName = `${TENANT_PREFIX}resume`;
    extraDbs.push(databaseName);
    await adminPool!.query(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    migrateDatabase(connectionUrl(adminUrl, databaseName));

    const plan = await control!.client.plan.findUniqueOrThrow({ where: { code: 'TRIAL' } });
    const password = 'resume-owner-password-123';
    const email = `resume-${RUN}@test.dev`;
    const user = await control!.client.user.create({
      data: { email, fullName: 'Resume Owner', passwordHash: await new PasswordService().hash(password) },
    });
    const tenant = await control!.client.tenant.create({
      data: {
        name: `Resume ${RUN}`,
        status: 'TRIAL',
        statusChangedAt: new Date(),
        planId: plan.id,
        trialEndsAt: new Date(Date.now() + 86_400_000),
      },
    });
    await control!.client.subscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 86_400_000),
        status: 'ACTIVE',
      },
    });
    const adminPassword = decodeURIComponent(admin.password);
    const adminUser = decodeURIComponent(admin.username);
    await control!.client.tenantDatabase.create({
      data: {
        tenantId: tenant.id,
        host: admin.hostname,
        port: admin.port ? Number(admin.port) : 3306,
        databaseName,
        dbUser: adminUser,
        passwordSealed: sealSecret(adminPassword, SECRET_KEY),
        schemaVersion: expectedSchemaVersion(),
        pendingCompanyNameAr: `Resumed Company ${RUN}`,
        state: 'PROVISIONING',
        createdAt: new Date(Date.now() - 3 * 60_000),
      },
    });
    await control!.client.userTenant.create({ data: { tenantId: tenant.id, userId: user.id } });

    runJob(['provision-resume'], 'create');
    const database = await control!.client.tenantDatabase.findUniqueOrThrow({ where: { tenantId: tenant.id } });
    expect(database.state).toBe('ACTIVE');
    expect(database.pendingCompanyNameAr).toBeNull();
    const resumed = prismaFor(connectionUrl(adminUrl, databaseName));
    tenantDbs.push({ name: databaseName, user: adminUser, ...resumed });
    const company = await resumed.client.company.findFirstOrThrow({ where: { tenantId: tenant.id } });
    expect(company.legalNameAr).toBe(`Resumed Company ${RUN}`);
    const login = await request(BASE).post('/api/v1/auth/login').send({
      email,
      password,
      tenantId: tenant.id.toString(),
    });
    expect(login.status).toBe(200);
  }, 120_000);

  it('adds and claims a pool database, rejects a non-empty database, and leaves no account when the pool is empty', async () => {
    const adminUrl = process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!;
    const admin = new URL(adminUrl);
    const poolDatabase = `${TENANT_PREFIX}pool`;
    extraDbs.push(poolDatabase);
    await adminPool!.query(`CREATE DATABASE \`${poolDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    const password = decodeURIComponent(admin.password);
    runJob(
      ['db-pool-add', poolDatabase, decodeURIComponent(admin.username), '--host', admin.hostname, '--port', admin.port || '3306'],
      'pool',
      { TENANT_DB_PASSWORD: password },
    );
    await stopApi();
    await startApi('pool');

    const pooled = await request(BASE).post('/api/v1/auth/register').send({
      tenantName: `Pooled ${RUN}`,
      ownerName: 'Pooled Owner',
      email: `pooled-${RUN}@test.dev`,
      password: PASSWORD,
    });
    expect(pooled.status).toBe(201);
    const pooledUser = await control!.client.user.findUniqueOrThrow({ where: { email: `pooled-${RUN}@test.dev` } });
    const pooledLink = await control!.client.userTenant.findFirstOrThrow({ where: { userId: pooledUser.id } });
    const poolRow = await control!.client.tenantDbPool.findFirstOrThrow({ where: { databaseName: poolDatabase } });
    expect(poolRow.claimedByTenantId).toBe(pooledLink.tenantId);
    createdUsers.delete(decodeURIComponent(admin.username));

    const nonEmpty = `${TENANT_PREFIX}nonempty`;
    extraDbs.push(nonEmpty);
    await adminPool!.query(`CREATE DATABASE \`${nonEmpty}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await adminPool!.query(`CREATE TABLE \`${nonEmpty}\`.sentinel (id INT PRIMARY KEY)`);
    expect(() =>
      runJob(
        ['db-pool-add', nonEmpty, decodeURIComponent(admin.username), '--host', admin.hostname, '--port', admin.port || '3306'],
        'pool',
        { TENANT_DB_PASSWORD: password },
      ),
    ).toThrow();
    expect(await control!.client.tenantDbPool.findFirst({ where: { databaseName: nonEmpty } })).toBeNull();

    const before = {
      users: await control!.client.user.count(),
      tenants: await control!.client.tenant.count(),
      subscriptions: await control!.client.subscription.count(),
    };
    const unavailable = await request(BASE).post('/api/v1/auth/register').send({
      tenantName: `No pool ${RUN}`,
      ownerName: 'No Pool Owner',
      email: `no-pool-${RUN}@test.dev`,
      password: PASSWORD,
    });
    expect([unavailable.status, unavailable.body.error.code]).toEqual([503, 'REGISTRATION_UNAVAILABLE']);
    expect({
      users: await control!.client.user.count(),
      tenants: await control!.client.tenant.count(),
      subscriptions: await control!.client.subscription.count(),
    }).toEqual(before);
  }, 180_000);

  it('provisions an isolated signup as pending approval without a trial subscription', async () => {
    await stopApi();
    await startApi('create', true, 'true');

    const email = `pending-${RUN}@test.dev`;
    const registration = await request(BASE).post('/api/v1/auth/register').send({
      tenantName: `Pending ${RUN}`,
      companyNameAr: `Pending Company ${RUN}`,
      ownerName: 'Pending Owner',
      email,
      password: PASSWORD,
    });
    expect(registration.status).toBe(201);

    const me = await request(BASE).get('/api/v1/me').set('Authorization', `Bearer ${registration.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.currentTenant.status).toBe('PENDING_APPROVAL');
    const tenantId = BigInt(me.body.currentTenant.tenantId as string);
    const tenant = await control!.client.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect([tenant.status, tenant.trialEndsAt]).toEqual(['PENDING_APPROVAL', null]);
    expect(await control!.client.subscription.count({ where: { tenantId } })).toBe(0);

    const database = await control!.client.tenantDatabase.findUniqueOrThrow({ where: { tenantId } });
    expect(database.state).toBe('ACTIVE');
    createdUsers.add(database.dbUser);
    const mirror = prismaFor(connectionUrl(process.env.TENANT_DB_ADMIN_URL || process.env.DATABASE_URL!, database.databaseName));
    tenantDbs.push({ name: database.databaseName, user: database.dbUser, ...mirror });
    const mirroredTenant = await mirror.client.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect([mirroredTenant.status, mirroredTenant.trialEndsAt]).toEqual(['PENDING_APPROVAL', null]);
    expect(await mirror.client.company.count({ where: { tenantId } })).toBe(1);
    expect(await mirror.client.tenantMembership.count({ where: { tenantId, status: 'ACTIVE' } })).toBe(1);

    const read = await request(BASE).get('/api/v1/parties?partyType=&isActive=').set('Authorization', `Bearer ${registration.body.accessToken}`);
    expect([read.status, read.body.error.code]).toEqual([403, 'TENANT_PENDING_APPROVAL']);
    const write = await request(BASE)
      .post('/api/v1/parties')
      .set('Authorization', `Bearer ${registration.body.accessToken}`)
      .send({ code: 'PENDING', nameAr: 'Pending', partyType: 'CUSTOMER' });
    expect([write.status, write.body.error.code]).toEqual([403, 'TENANT_PENDING_APPROVAL']);
  }, 180_000);
});
