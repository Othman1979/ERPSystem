/**
 * Journal draft edits use the document lock before updating a saved draft.
 * Run `pnpm --filter api build` first; this boots the built API against real MariaDB.
 */
import 'dotenv/config';
import { Decimal } from 'decimal.js';
import { randomUUID } from 'node:crypto';
import { withDocumentEditLock } from './support/document-locks.js';
import { addMember } from './support/members.js';
import { bootApi, kit, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const RUN = Date.now().toString(36);

let boot: Booted;
let h: ReturnType<typeof kit>;
let tokenA = '';
let tokenB = '';
let viewerToken = '';
let tenantId = '';
const accountsA: Record<string, string> = {};
const accountsB: Record<string, string> = {};

async function register(prefix: string) {
  const body = h.ok(
    await h.api().post('/api/v1/auth/register').send({
      tenantName: `Journal draft ${prefix} ${RUN}`,
      ownerName: 'Owner',
      email: `journal-draft-${prefix}-${RUN}@test.dev`,
      password: PASS,
    }),
    201,
    `register ${prefix}`,
  );
  return body.accessToken as string;
}

async function loadAccounts(token: string, into: Record<string, string>) {
  const chart = h.ok(await h.get(token, 'accounts'), 200, 'accounts') as { id: string; code: string }[];
  for (const account of chart) into[account.code] = account.id;
}

async function createDraft(token: string, accounts: Record<string, string>, description: string) {
  return h.ok(
    await h.api()
      .post('/api/v1/journal-entries')
      .set(h.auth(token))
      .send({
        entryDate: '2032-02-05',
        description,
        lines: [
          { accountId: accounts['5204'], debit: '100.000' },
          { accountId: accounts['1101'], credit: '100.000' },
        ],
      }),
    201,
    'create draft',
  ) as { id: string };
}

const editedBody = (accounts: Record<string, string>) => ({
  entryDate: '2032-02-20',
  description: 'Updated draft journal',
  lines: [
    { accountId: accounts['5204'], debit: '250.000' },
    { accountId: accounts['1101'], credit: '250.000' },
  ],
});

beforeAll(async () => {
  boot = await bootApi(3882);
  h = kit(boot.base, `journal-draft-${RUN}`);
  tokenA = await register('a');
  tokenB = await register('b');
  const [tenant] = (await boot.db.query('SELECT id FROM tenants WHERE name = ?', [
    `Journal draft a ${RUN}`,
  ])) as { id: bigint }[];
  tenantId = tenant!.id.toString();
  const viewer = await addMember(boot.base, tokenA, {
    email: `journal-draft-viewer-${RUN}@test.dev`,
    roleCode: 'VIEWER',
    password: PASS,
  });
  viewerToken = viewer.token;
  await loadAccounts(tokenA, accountsA);
  await loadAccounts(tokenB, accountsB);
  h.ok(
    await h.api()
      .post('/api/v1/fiscal-years')
      .set(h.auth(tokenA))
      .send({ code: '2032', startDate: '2032-01-01', endDate: '2032-12-31' }),
    201,
    'create fiscal year',
  );
}, 90_000);

afterAll(async () => {
  await stopApi(boot);
});

describe('journal draft editing', () => {
  it('updates a locked draft and posts the new balanced entry', async () => {
    const draft = await createDraft(tokenA, accountsA, 'Original draft journal');
    const response = await withDocumentEditLock(
      boot.base,
      tokenA,
      'JOURNAL_ENTRY',
      draft.id,
      (holderToken) =>
        h.api()
          .put(`/api/v1/journal-entries/${draft.id}`)
          .set(h.auth(tokenA))
          .set('X-Edit-Lock', holderToken)
          .send(editedBody(accountsA)),
    );
    expect(response.status).toBe(200);
    const detail = h.ok(
      await h.get(tokenA, `journal-entries/${draft.id}`),
      200,
      'updated draft',
    ) as {
      status: string;
      entryDate: string;
      description: string;
      lines: { accountId: string; debit: string; credit: string }[];
    };
    expect(detail.status).toBe('DRAFT');
    expect(detail.entryDate.slice(0, 10)).toBe('2032-02-20');
    expect(detail.description).toBe('Updated draft journal');
    expect(detail.lines.map((line) => [line.accountId, line.debit, line.credit])).toEqual([
      [accountsA['5204'], '250', '0'],
      [accountsA['1101'], '0', '250'],
    ]);

    h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'post updated draft');
    const posted = h.ok(
      await h.get(tokenA, `journal-entries/${draft.id}`),
      200,
      'posted updated entry',
    ) as { status: string; entryDate: string; description: string };
    expect(posted.status).toBe('POSTED');
    expect(posted.entryDate.slice(0, 10)).toBe('2032-02-20');
    expect(posted.description).toBe('Updated draft journal');
    const trialBalance = h.ok(
      await h.get(tokenA, 'reports/trial-balance?from=2032-01-01&to=2032-12-31'),
      200,
      'trial balance',
    ) as { balanced: boolean };
    expect(trialBalance.balanced).toBe(true);
  });

  it('rejects edits to a POSTED entry without changing it', async () => {
    const draft = await createDraft(tokenA, accountsA, 'Posted entry');
    h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'post entry');
    const before = h.ok(await h.get(tokenA, `journal-entries/${draft.id}`), 200, 'posted entry');
    const response = await withDocumentEditLock(
      boot.base,
      tokenA,
      'JOURNAL_ENTRY',
      draft.id,
      (holderToken) =>
        h.api()
          .put(`/api/v1/journal-entries/${draft.id}`)
          .set(h.auth(tokenA))
          .set('X-Edit-Lock', holderToken)
          .send(editedBody(accountsA)),
    );
    expect(h.err(response)).toEqual([409, 'ENTRY_NOT_DRAFT']);
    expect(h.ok(await h.get(tokenA, `journal-entries/${draft.id}`), 200, 'unchanged entry')).toEqual(before);
  });

  it('requires the caller to hold the lock and JOURNAL_MANAGE permission', async () => {
    const draft = await createDraft(tokenA, accountsA, 'Lock test');
    const withoutLock = await h.api()
      .put(`/api/v1/journal-entries/${draft.id}`)
      .set(h.auth(tokenA))
      .send(editedBody(accountsA));
    expect(h.err(withoutLock)).toEqual([409, 'DOCUMENT_LOCK_REQUIRED']);

    await withDocumentEditLock(boot.base, tokenA, 'JOURNAL_ENTRY', draft.id, async () => {
      const otherTab = await h.api()
        .put(`/api/v1/journal-entries/${draft.id}`)
        .set(h.auth(tokenA))
        .set('X-Edit-Lock', randomUUID())
        .send(editedBody(accountsA));
      expect(h.err(otherTab)).toEqual([409, 'DOCUMENT_LOCK_REQUIRED']);
    });

    const forbidden = await h.api()
      .put(`/api/v1/journal-entries/${draft.id}`)
      .set(h.auth(viewerToken))
      .send(editedBody(accountsA));
    expect(forbidden.status).toBe(403);
  });

  it('keeps a tenant B user from reading or updating tenant A draft', async () => {
    const draft = await createDraft(tokenA, accountsA, 'Tenant isolation');
    const before = h.ok(await h.get(tokenA, `journal-entries/${draft.id}`), 200, 'A draft');
    const otherTenant = await h.api()
      .put(`/api/v1/journal-entries/${draft.id}`)
      .set(h.auth(tokenB))
      .send(editedBody(accountsB));
    expect(otherTenant.status).toBe(404);
    expect((await h.get(tokenB, `journal-entries/${draft.id}`)).status).toBe(404);
    expect(h.ok(await h.get(tokenA, `journal-entries/${draft.id}`), 200, 'unchanged A draft')).toEqual(before);
  });

  it('unposts with an audited reason, retains the number, then edits and reposts the draft', async () => {
    const trialBalanceDebit = async () => {
      const trialBalance = h.ok(
        await h.get(tokenA, 'reports/trial-balance?from=2032-01-01&to=2032-12-31'),
        200,
        'trial balance',
      ) as { rows: { code: string; totalDebit: string }[] };
      return trialBalance.rows.find((row) => row.code === '5204')?.totalDebit ?? '0';
    };
    const startingDebit = new Decimal(await trialBalanceDebit());
    const draft = await createDraft(tokenA, accountsA, 'Unpost test');
    const posted = h.ok(
      await h.act(tokenA, `journal-entries/${draft.id}/post`),
      201,
      'post before unposting',
    ) as { entryNo: string };
    expect(new Decimal(await trialBalanceDebit()).eq(startingDebit.plus(100))).toBe(true);

    const missingReason = await h.api()
      .post(`/api/v1/journal-entries/${draft.id}/unpost`)
      .set(h.auth(tokenA))
      .set('Idempotency-Key', randomUUID())
      .send({});
    expect(h.err(missingReason)).toEqual([400, 'VALIDATION']);

    const denied = await h.api()
      .post(`/api/v1/journal-entries/${draft.id}/unpost`)
      .set(h.auth(viewerToken))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Correct the posted entry' });
    expect(denied.status).toBe(403);
    const isolated = await h.api()
      .post(`/api/v1/journal-entries/${draft.id}/unpost`)
      .set(h.auth(tokenB))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Correct the posted entry' });
    expect(isolated.status).toBe(404);

    const unposted = h.ok(
      await h.api()
        .post(`/api/v1/journal-entries/${draft.id}/unpost`)
        .set(h.auth(tokenA))
        .set('Idempotency-Key', randomUUID())
        .send({ reason: 'Correct the posted entry' }),
      201,
      'unpost entry',
    ) as { entryNo: string; status: string; postedAt: string | null; lines: unknown[] };
    expect(unposted).toMatchObject({ entryNo: posted.entryNo, status: 'DRAFT', postedAt: null });
    expect(unposted.lines).toHaveLength(2);
    expect(new Decimal(await trialBalanceDebit()).eq(startingDebit)).toBe(true);

    const deleted = await h.api()
      .delete(`/api/v1/journal-entries/${draft.id}`)
      .set(h.auth(tokenA));
    expect(h.err(deleted)).toEqual([409, 'UNPOSTED_ENTRY_NOT_DELETABLE']);

    const audits = (await boot.db.query(
      `SELECT CAST(before_json AS CHAR) AS before_json, CAST(after_json AS CHAR) AS after_json
         FROM audit_logs
        WHERE tenant_id = ? AND action = 'journal.unpost' AND entity_id = ?`,
      [tenantId, draft.id],
    )) as { before_json: string; after_json: string }[];
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]!.after_json)).toEqual({ reason: 'Correct the posted entry' });
    expect(JSON.parse(audits[0]!.before_json)).toMatchObject({
      entryNo: posted.entryNo,
      lines: [{ accountId: accountsA['5204'] }, { accountId: accountsA['1101'] }],
    });

    const amendRoute = await h.api()
      .post(`/api/v1/journal-entries/${draft.id}/amend`)
      .set(h.auth(tokenA))
      .send(editedBody(accountsA));
    expect(amendRoute.status).toBe(404);

    const update = await withDocumentEditLock(
      boot.base,
      tokenA,
      'JOURNAL_ENTRY',
      draft.id,
      (holderToken) =>
        h.api()
          .put(`/api/v1/journal-entries/${draft.id}`)
          .set(h.auth(tokenA))
          .set('X-Edit-Lock', holderToken)
          .send(editedBody(accountsA)),
    );
    expect(update.status).toBe(200);
    const reposted = h.ok(
      await h.act(tokenA, `journal-entries/${draft.id}/post`),
      201,
      'repost edited entry',
    ) as { entryNo: string; status: string };
    expect(reposted).toMatchObject({ entryNo: posted.entryNo, status: 'POSTED' });
    const tb = h.ok(
      await h.get(tokenA, 'reports/trial-balance?from=2032-01-01&to=2032-12-31'),
      200,
      'trial balance after repost',
    ) as { balanced: boolean; rows: { code: string; totalDebit: string }[] };
    expect(tb.balanced).toBe(true);
    expect(
      new Decimal(tb.rows.find((row) => row.code === '5204')?.totalDebit ?? 0).eq(startingDebit.plus(250)),
    ).toBe(true);
  });
});
