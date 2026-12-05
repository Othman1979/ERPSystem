import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EInvoiceWorker } from '../platform/einvoice/einvoice-worker.service.js';
import { ErrorEventsService } from '../platform/monitoring/error-events.service.js';
import { runAbortCleanups } from './abort-cleanup.js';
import { BackupDecryptService } from './backup/backup-decrypt.service.js';
import { BackupVerifyService } from './backup/backup-verify.service.js';
import { BackupService } from './backup/backup.service.js';
import { BackupRestoreTenantService } from './backup/backup-restore-tenant.service.js';
import { EInvoiceJobsModule } from './einvoice-jobs.module.js';
import { ErrorDigestService } from './error-digest.service.js';
import { IntegrityCheckModule } from './integrity-check.module.js';
import { IntegrityCheckService } from './integrity-check.service.js';
import { applyJobEnv } from './job-env.js';
import { JobsModule } from './jobs.module.js';
import { PasswordResetService } from './password-reset.service.js';
import { PlatformAdminGrantService } from './platform-admin-grant.service.js';
import { PreflightService } from './preflight.service.js';
import { PurgeExpiredService } from './purge-expired.service.js';
import { StockVerifyJobsModule } from './stock-verify-jobs.module.js';
import { StockVerifyService } from './stock-verify.service.js';
import { TenantPurgeService } from './tenant-purge.service.js';
import { TenantStatusService } from './tenant-status.service.js';
import { TenantDbPoolService } from '../platform/tenancy/tenant-db-pool.service.js';
import { TenantMigrationService } from '../platform/tenancy/tenant-migration.service.js';
import { TenantProvisioningService } from '../platform/tenancy/tenant-provisioning.service.js';
import { NotificationSendService } from './notification-send.service.js';

/**
 * One-shot job runner: `node dist/jobs/cli.js <job> [args]`.
 *   tenant-status                        daily Cron: subscription lifecycle (ADR-009 §3)
 *   einvoice-send                        Cron every minute: send the JoFotara outbox (ADR-009 §15)
 *   purge-tenant <id> [--confirm <name>] by hand: delete a cancelled tenant after retention (ADR-009 §14)
 *   purge-expired                        daily Cron: expired idempotency keys and refresh tokens (DB-12)
 *   preflight                            before/after a deployment: is the server ready (ADR-010 §10.1)
 *   grant-platform-admin <email> [--revoke]  by hand: the platform administrator (ADR-010 §10.1)
 *   reset-password <email> [--print-password]  by hand, in a terminal: a temporary password, sessions
 *                                        signed out (ADR-012). Outside a terminal it refuses, unless
 *                                        --print-password is given.
 *   backup                               daily Cron: database + uploaded files, encrypted, rotated (ADR-010 §10.2)
 *   backup-verify <folder|latest> [--keep]   monthly: restore into a scratch database and check it
 *   backup-decrypt <folder|latest> <outdir>  by hand: decrypt a backup for a manual restore (disaster recovery)
 *   error-digest                         hourly Cron: alert new errors to ALERT_WEBHOOK_URL (ADR-010 §10.3)
 *   integrity-check [--tenant <id>]       monthly / after a restore: references without a foreign key, collation (DB-15, DB-18)
 *   stock-verify                         daily Cron: stock projections and stock value vs the GL, every tenant (TRADE-20)
 * A Cron command that fails is recorded as a JOB error for the platform console.
 * Prints the result as JSON; exits 1 on failure, refusal or a failed check so Cron mail shows it.
 */
type Context = Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;

/** Sending stops after this, leaving the rest to the next minute's run. */
const SEND_BUDGET_MS = 50_000;
/** Once main() has settled, the process gets this long to exit before it is forced (a stuck handle must not keep a Cron job alive). */
const EXIT_GRACE_MS = 5_000;

interface Job {
  module: Type<unknown>;
  run: (app: Context, args: string[]) => Promise<unknown>;
  /** Run by Cron: a failure is recorded for the platform console (no one is watching). */
  cron?: boolean;
}

const JOBS: Record<string, Job> = {
  'tenant-status': { module: JobsModule, cron: true, run: (app) => app.get(TenantStatusService).run() },
  'einvoice-send': {
    module: EInvoiceJobsModule,
    cron: true,
    run: async (app) => {
      const worker = app.get(EInvoiceWorker);
      const started = Date.now();
      let claimed = 0;
      let runs = 0;
      for (;;) {
        const n = await worker.tick();
        runs += 1;
        claimed += n;
        if (n === 0 || Date.now() - started > SEND_BUDGET_MS) break;
      }
      return { runs, claimed, ms: Date.now() - started };
    },
  },
  'purge-tenant': {
    module: JobsModule,
    run: async (app, args) => {
      const id = args[0];
      if (!id || !/^\d+$/.test(id)) throw new Error('Usage: purge-tenant <tenantId> [--confirm "<tenant name>"]');
      const at = args.indexOf('--confirm');
      const purge = app.get(TenantPurgeService);
      if (at < 0) return { dryRun: true, ...(await purge.plan(BigInt(id))) };
      return { purged: true, ...(await purge.run(BigInt(id), args[at + 1] ?? '')) };
    },
  },
  'purge-expired': { module: JobsModule, cron: true, run: (app) => app.get(PurgeExpiredService).run() },
  preflight: { module: JobsModule, run: (app) => app.get(PreflightService).run() },
  'grant-platform-admin': {
    module: JobsModule,
    run: async (app, args) => {
      const email = args.find((a) => !a.startsWith('--'));
      if (!email) throw new Error('Usage: grant-platform-admin <email> [--revoke]');
      return app.get(PlatformAdminGrantService).set(email, !args.includes('--revoke'));
    },
  },
  'reset-password': {
    module: JobsModule,
    run: async (app, args) => {
      const email = args.find((a) => !a.startsWith('--'));
      if (!email) throw new Error('Usage: reset-password <email> [--print-password]');
      // Checked before anything is reset: the password is printed to stdout, which a log file or Cron mail would keep.
      if (!process.stdout.isTTY && !args.includes('--print-password')) {
        throw new Error(
          'reset-password prints a temporary password: run it in a terminal, or add --print-password to print it anyway',
        );
      }
      return app.get(PasswordResetService).run(email);
    },
  },
  backup: { module: JobsModule, cron: true, run: (app) => app.get(BackupService).run() },
  'error-digest': { module: JobsModule, cron: true, run: (app) => app.get(ErrorDigestService).run() },
  'notify-send': { module: JobsModule, cron: true, run: (app) => app.get(NotificationSendService).run() },
  'stock-verify': { module: StockVerifyJobsModule, cron: true, run: (app) => app.get(StockVerifyService).run() },
  'backup-verify': {
    module: JobsModule,
    run: async (app, args) => {
      const which = args.find((a) => !a.startsWith('--'));
      const at = args.indexOf('--tenant');
      const id = at < 0 ? undefined : args[at + 1];
      if (!which || (at >= 0 && (!id || !/^\d+$/.test(id)))) {
        throw new Error('Usage: backup-verify <backup folder | latest> [--keep] [--tenant <id>]');
      }
      return app.get(BackupVerifyService).run(which, args.includes('--keep'), id ? BigInt(id) : undefined);
    },
  },
  'backup-restore-tenant': {
    module: JobsModule,
    run: async (app, args) => {
      const confirmAt = args.indexOf('--confirm');
      const confirmName = confirmAt < 0 ? undefined : args[confirmAt + 1];
      const operands = args.filter(
        (arg, index) => !arg.startsWith('--') && !(confirmAt >= 0 && index === confirmAt + 1),
      );
      const [which, id] = operands;
      if (!which || !id || !/^\d+$/.test(id) || !confirmName) {
        throw new Error('Usage: backup-restore-tenant <folder | latest> <tenantId> --confirm "<tenant name>"');
      }
      return app.get(BackupRestoreTenantService).run(which, BigInt(id), confirmName);
    },
  },
  'backup-decrypt': {
    module: JobsModule,
    run: async (app, args) => {
      const [which, outDir] = args.filter((a) => !a.startsWith('--'));
      if (!which || !outDir) throw new Error('Usage: backup-decrypt <backup folder | latest> <outdir>');
      return app.get(BackupDecryptService).run(which, outDir);
    },
  },
  'integrity-check': {
    module: IntegrityCheckModule,
    run: async (app, args) => {
      const at = args.indexOf('--tenant');
      const id = at < 0 ? undefined : args[at + 1];
      if (at >= 0 && (!id || !/^\d+$/.test(id))) throw new Error('Usage: integrity-check [--tenant <tenantId>]');
      return app.get(IntegrityCheckService).run(id === undefined ? undefined : BigInt(id));
    },
  },
  'db-pool-add': {
    module: JobsModule,
    run: async (app, args) => {
      const hostAt = args.indexOf('--host');
      const portAt = args.indexOf('--port');
      const hostText = hostAt >= 0 ? args[hostAt + 1] : undefined;
      const portText = portAt >= 0 ? args[portAt + 1] : undefined;
      const values = new Set<number>();
      if (hostAt >= 0) values.add(hostAt + 1);
      if (portAt >= 0) values.add(portAt + 1);
      const operands = args.filter((arg, index) => !arg.startsWith('--') && !values.has(index));
      const database = operands[0];
      const user = operands[1];
      if (
        operands.length !== 2 ||
        !database ||
        !user ||
        (hostAt >= 0 && (!hostText || hostText.startsWith('--'))) ||
        (portAt >= 0 && (!portText || portText.startsWith('--')))
      ) {
        throw new Error('Usage: db-pool-add <database> <user> [--host h] [--port p]');
      }
      if (portAt >= 0 && (!portText || !/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65_535)) {
        throw new Error('Usage: db-pool-add <database> <user> [--host h] [--port p]');
      }
      return app.get(TenantDbPoolService).add(
        database,
        user,
        hostText,
        portText ? Number(portText) : undefined,
      );
    },
  },
  'db-pool-fill': {
    module: JobsModule,
    run: async (app, args) => {
      const at = args.indexOf('--count');
      const countText = at >= 0 ? args[at + 1] : undefined;
      if (at >= 0 && (!countText || !/^\d+$/.test(countText) || Number(countText) < 1)) {
        throw new Error('Usage: db-pool-fill [--count n]');
      }
      return app.get(TenantDbPoolService).fill(countText ? Number(countText) : undefined);
    },
  },
  'db-pool-status': { module: JobsModule, run: (app) => app.get(TenantDbPoolService).status() },
  'migrate-all': {
    module: JobsModule,
    run: async (app, args) => {
      const at = args.indexOf('--tenant');
      const id = at < 0 ? undefined : args[at + 1];
      if (at >= 0 && (!id || !/^\d+$/.test(id))) throw new Error('Usage: migrate-all [--tenant id]');
      return app.get(TenantMigrationService).run(id === undefined ? undefined : BigInt(id));
    },
  },
  'provision-resume': {
    module: JobsModule,
    run: async (app) => {
      const result = await app.get(TenantProvisioningService).resumePending();
      return { ...result, ok: result.failed === 0 };
    },
  },
};

/**
 * An interrupted job removes what it registered (partial backup, scratch
 * folder with credentials) before the process exits. The exit codes follow
 * the shell convention: 128 + the signal number.
 */
function exitOnSignal(signal: 'SIGINT' | 'SIGTERM'): void {
  process.once(signal, () => {
    console.error(`${signal}: cleaning up, then exiting`);
    void runAbortCleanups().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  });
}

async function main(): Promise<void> {
  const [name = '', ...args] = process.argv.slice(2);
  const job = JOBS[name];
  if (!job) {
    console.error(`Unknown job "${name}". Jobs: ${Object.keys(JOBS).join(', ')}`);
    process.exitCode = 2;
    return;
  }
  exitOnSignal('SIGINT');
  exitOnSignal('SIGTERM');
  // A command never starts the in-process e-invoice loop: it runs once and exits.
  process.env.EINVOICE_WORKER = 'off';
  // A small database pool unless the Cron line passes DB_POOL_SIZE (DB-07).
  applyJobEnv(process.env);
  const app = await NestFactory.createApplicationContext(job.module, { logger: ['error', 'warn'] });
  try {
    const result = await job.run(app, args);
    console.log(JSON.stringify({ job: name, ...(result as object) }, null, 2));
    // A job that reports checks (preflight) fails the command when one fails.
    if ((result as { ok?: unknown }).ok === false) process.exitCode = 1;
  } catch (err) {
    // Recording never throws; the error still fails the command (Cron mail).
    if (job.cron) await app.get(ErrorEventsService, { strict: false }).record({ source: 'JOB', error: err, path: name });
    throw err;
  } finally {
    await app.close();
  }
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => {
    // Unref'd: a finished command exits at once; only a handle that keeps the loop alive reaches this exit.
    setTimeout(() => process.exit(process.exitCode ?? 0), EXIT_GRACE_MS).unref();
  });
