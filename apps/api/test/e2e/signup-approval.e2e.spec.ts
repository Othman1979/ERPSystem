import 'dotenv/config';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import request from 'supertest';
import mariadb, { type Connection } from 'mariadb';
import { testDatabaseUrl, TEST_DB_NAME } from './support/test-db.js';

const API_DIR = path.resolve(import.meta.dirname, '..', '..');
const RUN = Date.now().toString(36);
const PASS = 'signup-approval-test-password';
const DAY = 24 * 60 * 60 * 1000;

let apiPort = 0;
let server: ChildProcess | undefined;
let webhookServer: HttpServer | undefined;
let databaseUrl = '';
let db: Connection;
let adminToken = '';
let ownerAToken = '';
let ownerBToken = '';
let tenantA = '';
let tenantB = '';
let ownerAEmail = '';
let ownerARegistration: request.Response;
const webhookMessages: string[] = [];
let registrationCount = 0;

function api() {
  return request(`http://127.0.0.1:${apiPort}`);
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function startWebhook(): Promise<string> {
  webhookServer = createHttpServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      const message = JSON.parse(body) as { text?: string };
      if (message.text) webhookMessages.push(message.text);
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    webhookServer!.once('error', reject);
    webhookServer!.listen(0, '127.0.0.1', resolve);
  });
  const port = (webhookServer.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}/alerts`;
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await api().get('/api/v1/health')).status === 200) return;
    } catch {
      // The API is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Signup approval API did not become healthy');
}

async function register(tag: string): Promise<{ token: string; email: string; tenantId: string; response: request.Response }> {
  const email = `signup-${tag}-${RUN}@test.dev`;
  const response = await api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', `198.51.100.${++registrationCount}`)
    .send({ tenantName: `Signup ${tag} ${RUN}`, ownerName: `Owner ${tag}`, email, password: PASS });
  const token = response.body.accessToken as string;
  const me = await api().get('/api/v1/me').set(auth(token));
  return { token, email, tenantId: me.body.currentTenant.tenantId as string, response };
}

function refreshCookie(response: request.Response): string {
  const cookies = response.headers['set-cookie'] as unknown as string[];
  const cookie = cookies.find((value) => value.startsWith('refresh_token='));
  if (!cookie) throw new Error('Registration did not set a refresh cookie');
  return cookie.split(';')[0]!;
}

beforeAll(async () => {
  databaseUrl = testDatabaseUrl();
  apiPort = await freePort();
  const webhookUrl = await startWebhook();
  server = spawn('node', ['dist/main.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      API_PORT: String(apiPort),
      NODE_ENV: 'test',
      SIGNUP_APPROVAL: 'true',
      ALERT_WEBHOOK_URL: webhookUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (data) => process.stderr.write(`[signup-approval-api] ${data}`));

  const url = new URL(databaseUrl);
  db = await mariadb.createConnection({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: TEST_DB_NAME,
  });
  await waitForHealth();

  const ownerA = await register('a');
  ownerAToken = ownerA.token;
  ownerAEmail = ownerA.email;
  tenantA = ownerA.tenantId;
  ownerARegistration = ownerA.response;

  const ownerB = await register('b');
  ownerBToken = ownerB.token;
  tenantB = ownerB.tenantId;

  const platformOwner = await register('platform-admin');
  await db.query('UPDATE users SET is_platform_admin = 1 WHERE email = ?', [platformOwner.email]);
  const platformLogin = await api()
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', '198.51.100.99')
    .send({ email: platformOwner.email, password: PASS });
  adminToken = platformLogin.body.accessToken as string;
}, 60_000);

afterAll(async () => {
  if (server) {
    server.kill('SIGTERM');
    await once(server, 'exit').catch(() => undefined);
  }
  if (webhookServer) {
    await new Promise<void>((resolve) => webhookServer!.close(() => resolve()));
  }
  await db?.end();
});

describe('platform-admin signup approval (shared tenancy)', () => {
  it('creates pending signups without trial access and keeps /me, refresh, and logout available', async () => {
    const rows = (await db.query(
      `SELECT status, trial_ends_at
         FROM tenants
        WHERE id = ?`,
      [tenantA],
    )) as { status: string; trial_ends_at: Date | null }[];
    expect(rows).toEqual([{ status: 'PENDING_APPROVAL', trial_ends_at: null }]);
    expect(await db.query('SELECT id FROM subscriptions WHERE tenant_id = ?', [tenantA])).toHaveLength(0);
    expect(webhookMessages).toContain(`new sign-up pending approval: Signup a ${RUN} / ${ownerAEmail}`);

    const me = await api().get('/api/v1/me').set(auth(ownerAToken));
    expect([me.status, me.body.currentTenant.status]).toEqual([200, 'PENDING_APPROVAL']);
    expect(me.body.currentTenant.modules).toEqual([]);
    expect(
      await db.query('SELECT module FROM tenant_modules WHERE tenant_id = ?', [tenantA]),
    ).toHaveLength(0);
    const read = await api().get('/api/v1/parties?partyType=&isActive=').set(auth(ownerAToken));
    expect([read.status, read.body.error.code]).toEqual([403, 'TENANT_PENDING_APPROVAL']);
    const write = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: 'WAIT', nameAr: 'Waiting', partyType: 'CUSTOMER' });
    expect([write.status, write.body.error.code]).toEqual([403, 'TENANT_PENDING_APPROVAL']);

    const refreshed = await api()
      .post('/api/v1/auth/refresh')
      .set('Cookie', [refreshCookie(ownerARegistration)]);
    expect(refreshed.status).toBe(200);
    const logout = await api()
      .post('/api/v1/auth/logout')
      .set('Cookie', [refreshCookie(refreshed)]);
    expect(logout.status).toBe(204);
  });

  it('lists pending tenants and denies another tenant owner platform-admin actions', async () => {
    const list = await api()
      .get('/api/v1/admin/tenants?status=PENDING_APPROVAL&page=1&pageSize=50')
      .set(auth(adminToken));
    expect(list.status).toBe(200);
    expect(list.body.items.map((tenant: { id: string }) => tenant.id)).toEqual(
      expect.arrayContaining([tenantA, tenantB]),
    );

    const approve = await api().post(`/api/v1/admin/tenants/${tenantA}/approve`).set(auth(ownerBToken));
    expect(approve.status).toBe(403);
    const reject = await api()
      .post(`/api/v1/admin/tenants/${tenantA}/reject`)
      .set(auth(ownerBToken))
      .send({ reason: 'Not authorized' });
    expect(reject.status).toBe(403);
  });

  it('approves a pending tenant once and starts the configured trial', async () => {
    const before = Date.now();
    const response = await api().post(`/api/v1/admin/tenants/${tenantA}/approve`).set(auth(adminToken));
    expect([response.status, response.body.status]).toEqual([201, 'TRIAL']);
    const approvedMe = await api().get('/api/v1/me').set(auth(ownerAToken));
    expect(approvedMe.body.currentTenant.modules).toEqual(['INVENTORY', 'TRADE', 'PAYROLL']);
    expect(
      await db.query(
        'SELECT module FROM tenant_modules WHERE tenant_id = ? ORDER BY module',
        [tenantA],
      ),
    ).toEqual([{ module: 'INVENTORY' }, { module: 'TRADE' }, { module: 'PAYROLL' }]);

    const tenants = (await db.query(
      'SELECT status, trial_ends_at, status_changed_at FROM tenants WHERE id = ?',
      [tenantA],
    )) as { status: string; trial_ends_at: Date; status_changed_at: Date }[];
    expect(tenants[0]!.status).toBe('TRIAL');
    expect(tenants[0]!.status_changed_at.getTime()).toBeGreaterThanOrEqual(before);
    const trialDays = Number(process.env.TRIAL_DAYS ?? 14);
    expect(
      Math.abs(tenants[0]!.trial_ends_at.getTime() - Date.now() - trialDays * DAY),
    ).toBeLessThan(5_000);

    const subscriptions = (await db.query(
      `SELECT p.code, s.period_start, s.period_end, s.status, s.notes
         FROM subscriptions s
         JOIN plans p ON p.id = s.plan_id
        WHERE s.tenant_id = ? AND p.code = 'TRIAL'`,
      [tenantA],
    )) as { code: string; period_start: Date; period_end: Date; status: string; notes: string }[];
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]).toMatchObject({ code: 'TRIAL', status: 'ACTIVE', notes: 'Trial period' });
    expect(subscriptions[0]!.period_end.toISOString().slice(0, 10)).toBe(
      tenants[0]!.trial_ends_at.toISOString().slice(0, 10),
    );
    expect(
      await db.query("SELECT id FROM audit_logs WHERE action = 'admin.tenant_approve' AND entity_id = ?", [tenantA]),
    ).toHaveLength(1);

    expect((await api().get('/api/v1/parties?partyType=&isActive=').set(auth(ownerAToken))).status).toBe(200);
    const write = await api()
      .post('/api/v1/parties')
      .set(auth(ownerAToken))
      .send({ code: 'AFTER', nameAr: 'After approval', partyType: 'CUSTOMER' });
    expect(write.status).toBe(201);
    const repeated = await api().post(`/api/v1/admin/tenants/${tenantA}/approve`).set(auth(adminToken));
    expect([repeated.status, repeated.body.error.code]).toEqual([409, 'CONFLICT']);
  });

  it('approves a pending tenant with only the explicitly selected PAYROLL module', async () => {
    const selected = await register('selected-modules');
    await db.query(
      "INSERT INTO tenant_modules (tenant_id, module) VALUES (?, 'INVENTORY'), (?, 'TRADE'), (?, 'PAYROLL')",
      [selected.tenantId, selected.tenantId, selected.tenantId],
    );
    const approval = await api()
      .post(`/api/v1/admin/tenants/${selected.tenantId}/approve`)
      .set(auth(adminToken))
      .send({ modules: ['PAYROLL'] });
    expect([approval.status, approval.body.status]).toEqual([201, 'TRIAL']);

    const me = await api().get('/api/v1/me').set(auth(selected.token));
    expect(me.body.currentTenant.modules).toEqual(['PAYROLL']);
    expect(
      await db.query(
        'SELECT module FROM tenant_modules WHERE tenant_id = ? ORDER BY module',
        [selected.tenantId],
      ),
    ).toEqual([{ module: 'PAYROLL' }]);
  });

  it('restricts other status changes and rejects pending tenants with a reason', async () => {
    const pendingTarget = await api()
      .patch(`/api/v1/admin/tenants/${tenantB}/status`)
      .set(auth(adminToken))
      .send({ status: 'PENDING_APPROVAL' });
    expect(pendingTarget.status).toBe(400);
    const pendingExit = await api()
      .patch(`/api/v1/admin/tenants/${tenantB}/status`)
      .set(auth(adminToken))
      .send({ status: 'TRIAL' });
    expect([pendingExit.status, pendingExit.body.error.code]).toEqual([409, 'CONFLICT']);
    const subscription = await api()
      .post(`/api/v1/admin/tenants/${tenantB}/subscriptions`)
      .set(auth(adminToken))
      .send({ planCode: 'BASIC', periodStart: '2099-01-01', periodEnd: '2099-01-31' });
    expect([subscription.status, subscription.body.error.code]).toEqual([409, 'CONFLICT']);

    const missingReason = await api().post(`/api/v1/admin/tenants/${tenantB}/reject`).set(auth(adminToken)).send({});
    expect(missingReason.status).toBe(400);
    const response = await api()
      .post(`/api/v1/admin/tenants/${tenantB}/reject`)
      .set(auth(adminToken))
      .send({ reason: 'Signup does not meet eligibility requirements' });
    expect([response.status, response.body.status]).toEqual([201, 'CANCELLED']);

    const cancelled = (await db.query(
      'SELECT status, status_changed_at FROM tenants WHERE id = ?',
      [tenantB],
    )) as { status: string; status_changed_at: Date }[];
    expect(cancelled[0]!.status).toBe('CANCELLED');
    expect(cancelled[0]!.status_changed_at).not.toBeNull();
    const audit = (await db.query(
      "SELECT after_json FROM audit_logs WHERE action = 'admin.tenant_reject' AND entity_id = ?",
      [tenantB],
    )) as { after_json: unknown }[];
    const after = typeof audit[0]!.after_json === 'string' ? JSON.parse(audit[0]!.after_json) : audit[0]!.after_json;
    expect(after).toMatchObject({ status: 'CANCELLED', reason: 'Signup does not meet eligibility requirements' });

    expect((await api().get('/api/v1/parties?partyType=&isActive=').set(auth(ownerBToken))).status).toBe(200);
    const blockedWrite = await api()
      .post('/api/v1/parties')
      .set(auth(ownerBToken))
      .send({ code: 'REJECTED', nameAr: 'Rejected', partyType: 'CUSTOMER' });
    expect([blockedWrite.status, blockedWrite.body.error.code]).toEqual([403, 'TENANT_READ_ONLY']);

    const approveNonPending = await api().post(`/api/v1/admin/tenants/${tenantB}/approve`).set(auth(adminToken));
    expect([approveNonPending.status, approveNonPending.body.error.code]).toEqual([409, 'CONFLICT']);
    const rejectNonPending = await api()
      .post(`/api/v1/admin/tenants/${tenantB}/reject`)
      .set(auth(adminToken))
      .send({ reason: 'Already rejected' });
    expect([rejectNonPending.status, rejectNonPending.body.error.code]).toEqual([409, 'CONFLICT']);

    const reactivated = await api()
      .patch(`/api/v1/admin/tenants/${tenantB}/status`)
      .set(auth(adminToken))
      .send({ status: 'TRIAL' });
    expect([reactivated.status, reactivated.body.status]).toEqual([200, 'TRIAL']);
    const trial = (await db.query('SELECT status, trial_ends_at FROM tenants WHERE id = ?', [tenantB])) as {
      status: string;
      trial_ends_at: Date | null;
    }[];
    expect(trial[0]!.status).toBe('TRIAL');
    expect(trial[0]!.trial_ends_at).not.toBeNull();
    const trialDays = Number(process.env.TRIAL_DAYS ?? 14);
    expect(
      Math.abs(trial[0]!.trial_ends_at!.getTime() - Date.now() - trialDays * DAY),
    ).toBeLessThan(5_000);
    const statusAudit = (await db.query(
      "SELECT after_json FROM audit_logs WHERE action = 'admin.tenant_status' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      [tenantB],
    )) as { after_json: unknown }[];
    const statusAfter =
      typeof statusAudit[0]!.after_json === 'string'
        ? JSON.parse(statusAudit[0]!.after_json)
        : statusAudit[0]!.after_json;
    expect(statusAfter).toMatchObject({ status: 'TRIAL', trialEndsAt: expect.any(String) });
  });
});
