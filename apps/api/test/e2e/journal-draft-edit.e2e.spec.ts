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
let accountantToken = '';
let tenantId = '';
let fiscalYearId = '';
let bankAccountId = '';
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

async function postManual(token: string, entryDate: string, lines: object[]) {
  const draft = h.ok(
    await h.api().post('/api/v1/journal-entries').set(h.auth(token)).send({ entryDate, lines }),
    201,
    'create manual entry',
  ) as { id: string };
  return {
    id: draft.id,
    ...h.ok(await h.act(token, `journal-entries/${draft.id}/post`), 201, 'post manual entry') as { entryNo: string },
  };
}

async function unpostError(id: string, reason = 'Correct the posted entry') {
  return h.err(await h.act(tokenA, `journal-entries/${id}/unpost`, { reason }));
}

async function assertBalanced() {
  const tb = h.ok(
    await h.get(tokenA, 'reports/trial-balance?from=2032-01-01&to=2033-12-31'),
    200,
    'trial balance',
  ) as { balanced: boolean };
  expect(tb.balanced).toBe(true);
}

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
  accountantToken = (
    await addMember(boot.base, tokenA, {
      email: `journal-draft-accountant-${RUN}@test.dev`,
      roleCode: 'ACCOUNTANT',
      password: PASS,
    })
  ).token;
  await loadAccounts(tokenA, accountsA);
  await loadAccounts(tokenB, accountsB);
  const year = h.ok(
    await h.api()
      .post('/api/v1/fiscal-years')
      .set(h.auth(tokenA))
      .send({ code: '2032', startDate: '2032-01-01', endDate: '2032-12-31' }),
    201,
    'create fiscal year',
  ) as { id: string };
  fiscalYearId = year.id;
  h.ok(
    await h.api().post('/api/v1/fiscal-years').set(h.auth(tokenA))
      .send({ code: '2033', startDate: '2033-01-01', endDate: '2033-12-31' }),
    201,
    'create next fiscal year',
  );
  bankAccountId = (
    h.ok(
      await h.api().post('/api/v1/bank-accounts').set(h.auth(tokenA))
        .send({ bankName: 'Journal test bank', accountId: accountsA['1102'] }),
      201,
      'create bank account',
    ) as { id: string }
  ).id;
}, 90_000);

afterAll(async () => {
  if (boot && h && tokenA) await assertBalanced();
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
          .send({ ...editedBody(accountsA), voucherType: 'PAYMENT_VOUCHER' }),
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
      voucherType: string;
      lines: { accountId: string; debit: string; credit: string }[];
    };
    expect(detail.status).toBe('DRAFT');
    expect(detail.entryDate.slice(0, 10)).toBe('2032-02-20');
    expect(detail.description).toBe('Updated draft journal');
    expect(detail.voucherType).toBe('PAYMENT_VOUCHER');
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

describe('journal unpost refusal guards', () => {
  it('rejects a short reason and a lock held by another user', async () => {
    const entry = await postManual(tokenA, '2032-03-02', [
      { accountId: accountsA['5204'], debit: '10.000' },
      { accountId: accountsA['1101'], credit: '10.000' },
    ]);
    expect(await unpostError(entry.id, 'no')).toEqual([400, 'VALIDATION']);

    const blocked = await withDocumentEditLock(
      boot.base,
      accountantToken,
      'JOURNAL_ENTRY',
      entry.id,
      () => h.act(tokenA, `journal-entries/${entry.id}/unpost`, { reason: 'Correct the posted entry' }),
    );
    expect(h.err(blocked)).toEqual([409, 'DOCUMENT_LOCKED']);
  });

  it('refuses a reversed entry and the reversal entry', async () => {
    const entry = await postManual(tokenA, '2032-03-03', [
      { accountId: accountsA['5204'], debit: '12.000' },
      { accountId: accountsA['1101'], credit: '12.000' },
    ]);
    h.ok(
      await h.act(tokenA, `journal-entries/${entry.id}/reverse`, { reversalDate: '2032-03-04' }),
      201,
      'reverse journal entry',
    );
    expect(await unpostError(entry.id)).toEqual([409, 'ENTRY_ALREADY_REVERSED']);
    const [reversal] = (await boot.db.query(
      'SELECT id FROM journal_entries WHERE tenant_id = ? AND reversal_of_id = ?',
      [tenantId, entry.id],
    )) as { id: bigint }[];
    expect(await unpostError(reversal!.id.toString())).toEqual([409, 'CONFLICT']);
  });

  it('refuses closing, opening, and document-generated entries', async () => {
    const closing = await postManual(tokenA, '2032-03-05', [
      { accountId: accountsA['5204'], debit: '13.000' },
      { accountId: accountsA['1101'], credit: '13.000' },
    ]);
    await boot.db.query('UPDATE journal_entries SET is_closing = 1 WHERE tenant_id = ? AND id = ?', [
      tenantId,
      closing.id,
    ]);
    expect(await unpostError(closing.id)).toEqual([409, 'CONFLICT']);

    const opening = await postManual(tokenA, '2032-03-06', [
      { accountId: accountsA['5204'], debit: '14.000' },
      { accountId: accountsA['1101'], credit: '14.000' },
    ]);
    await boot.db.query('UPDATE journal_entries SET is_opening = 1 WHERE tenant_id = ? AND id = ?', [
      tenantId,
      opening.id,
    ]);
    expect(await unpostError(opening.id)).toEqual([409, 'REVERSE_VIA_DOCUMENT']);

    const payment = h.ok(
      await h.act(tokenA, 'payments', {
        paymentDate: '2032-03-07',
        cashAccountId: accountsA['1102'],
        expenseAccountId: accountsA['5204'],
        amount: '15.000',
      }),
      201,
      'create non-manual payment',
    ) as { id: string };
    const [generated] = (await boot.db.query(
      'SELECT journal_entry_id AS journalEntryId FROM payments WHERE tenant_id = ? AND id = ?',
      [tenantId, payment.id],
    )) as { journalEntryId: bigint }[];
    expect(await unpostError(generated!.journalEntryId.toString())).toEqual([409, 'REVERSE_VIA_DOCUMENT']);
  });

  it('refuses bank-matched lines and entries covered by reconciled statements', async () => {
    const matched = await postManual(tokenA, '2032-04-08', [
      { accountId: accountsA['1102'], debit: '20.000' },
      { accountId: accountsA['4101'], credit: '20.000' },
    ]);
    const statement = h.ok(
      await h.act(tokenA, 'bank-statements', {
        bankAccountId,
        startDate: '2032-04-01',
        endDate: '2032-04-30',
        openingBalance: '0.000',
        closingBalance: '20.000',
      }),
      201,
      'create matched statement',
    ) as { id: string };
    const statementWithLine = h.ok(
      await h.act(tokenA, `bank-statements/${statement.id}/lines`, {
        lineDate: '2032-04-08',
        deposit: '20.000',
      }),
      201,
      'add matching statement line',
    ) as { lines: { id: string }[] };
    const [journalLine] = (await boot.db.query(
      'SELECT id FROM journal_lines WHERE tenant_id = ? AND journal_entry_id = ? AND account_id = ?',
      [tenantId, matched.id, accountsA['1102']],
    )) as { id: bigint }[];
    await boot.db.query(
      `INSERT INTO bank_statement_matches (tenant_id, statement_id, statement_line_id, journal_line_id)
       VALUES (?, ?, ?, ?)`,
      [tenantId, statement.id, statementWithLine.lines[0]!.id, journalLine!.id],
    );
    expect(await unpostError(matched.id)).toEqual([409, 'CONFLICT']);

    const covered = await postManual(tokenA, '2032-04-10', [
      { accountId: accountsA['1102'], debit: '21.000' },
      { accountId: accountsA['4101'], credit: '21.000' },
    ]);
    await boot.db.query(
      "UPDATE bank_statements SET status = 'RECONCILED' WHERE tenant_id = ? AND id = ?",
      [tenantId, statement.id],
    );
    expect(await unpostError(covered.id)).toEqual([409, 'CONFLICT']);
  });

  it('refuses to repost a numbered entry into reconciled bank coverage', async () => {
    const [statement] = (await boot.db.query(
      `SELECT id FROM bank_statements
       WHERE tenant_id = ? AND bank_account_id = ? AND status = 'RECONCILED'
       ORDER BY id DESC LIMIT 1`,
      [tenantId, bankAccountId],
    )) as { id: bigint }[];
    expect(statement).toBeDefined();

    const entry = await postManual(tokenA, '2032-05-02', [
      { accountId: accountsA['1102'], debit: '23.000' },
      { accountId: accountsA['4101'], credit: '23.000' },
    ]);
    h.ok(
      await h.act(tokenA, `journal-entries/${entry.id}/unpost`, { reason: 'Move into reconciled coverage' }),
      201,
      'unpost bank entry',
    );
    const updateDate = (entryDate: string) =>
      withDocumentEditLock(
        boot.base,
        tokenA,
        'JOURNAL_ENTRY',
        entry.id,
        (holderToken) =>
          h.api()
            .put(`/api/v1/journal-entries/${entry.id}`)
            .set(h.auth(tokenA))
            .set('X-Edit-Lock', holderToken)
            .send({
              entryDate,
              lines: [
                { accountId: accountsA['1102'], debit: '23.000' },
                { accountId: accountsA['4101'], credit: '23.000' },
              ],
            }),
      );
    expect((await updateDate('2032-04-15')).status).toBe(200);
    expect(h.err(await h.act(tokenA, `journal-entries/${entry.id}/post`))).toEqual([409, 'CONFLICT']);

    expect((await updateDate('2032-05-02')).status).toBe(200);
    h.ok(await h.act(tokenA, `journal-entries/${entry.id}/post`), 201, 'repost outside reconciled coverage');
  });

  it('refuses entries in closed periods', async () => {
    const entry = await postManual(tokenA, '2032-05-04', [
      { accountId: accountsA['5204'], debit: '22.000' },
      { accountId: accountsA['1101'], credit: '22.000' },
    ]);
    const year = h.ok(await h.get(tokenA, `fiscal-years/${fiscalYearId}`), 200, 'fiscal year') as {
      periods: { id: string; periodNo: number }[];
    };
    const may = year.periods.find((period) => period.periodNo === 5)!;
    h.ok(await h.act(tokenA, `fiscal-periods/${may.id}/close`), 201, 'close May');
    expect(await unpostError(entry.id)).toEqual([409, 'PERIOD_CLOSED']);
  });

  it('reallocates the number and audits previousEntryNo when reposted in another fiscal year', async () => {
    const entry = await postManual(tokenA, '2032-11-10', [
      { accountId: accountsA['5204'], debit: '30.000' },
      { accountId: accountsA['1101'], credit: '30.000' },
    ]);
    h.ok(await h.act(tokenA, `journal-entries/${entry.id}/unpost`, { reason: 'Move to the next fiscal year' }), 201, 'unpost');
    const edit = await withDocumentEditLock(
      boot.base,
      tokenA,
      'JOURNAL_ENTRY',
      entry.id,
      (holderToken) => h.api()
        .put(`/api/v1/journal-entries/${entry.id}`)
        .set(h.auth(tokenA))
        .set('X-Edit-Lock', holderToken)
        .send({
          entryDate: '2033-01-05',
          description: 'Next fiscal year',
          lines: [
            { accountId: accountsA['5204'], debit: '30.000' },
            { accountId: accountsA['1101'], credit: '30.000' },
          ],
        }),
    );
    expect(edit.status).toBe(200);
    const reposted = h.ok(
      await h.act(tokenA, `journal-entries/${entry.id}/post`),
      201,
      'repost in next fiscal year',
    ) as { entryNo: string };
    expect(reposted.entryNo).not.toBe(entry.entryNo);
    const [audit] = (await boot.db.query(
      `SELECT CAST(after_json AS CHAR) AS after_json FROM audit_logs
        WHERE tenant_id = ? AND action = 'journal.post' AND entity_id = ?
        ORDER BY id DESC LIMIT 1`,
      [tenantId, entry.id],
    )) as { after_json: string }[];
    expect(JSON.parse(audit!.after_json)).toMatchObject({ previousEntryNo: entry.entryNo });
  });
});
