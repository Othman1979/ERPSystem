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

  it('lists virtual system kinds and allocates custom numbers without changing JV numbering', async () => {
    const jv1 = await postManual(tokenA, '2032-02-07', [
      { accountId: accountsA['5204'], debit: '10.000' },
      { accountId: accountsA['1101'], credit: '10.000' },
    ]);
    expect(jv1.entryNo).toMatch(/^JV-2032-/);
    const created = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA)).send({
        code: 'ADJ',
        nameAr: 'تسوية',
        nameEn: 'Adjustment',
        prefix: 'ADJ',
        startNumber: 1,
        padding: 4,
      }),
      201,
      'create voucher kind',
    ) as { id: string };
    const createCustom = async () => h.ok(
      await h.api().post('/api/v1/journal-entries').set(h.auth(tokenA)).send({
        entryDate: '2032-03-01',
        voucherKindId: created.id,
        lines: [
          { accountId: accountsA['5204'], debit: '12.000' },
          { accountId: accountsA['1101'], credit: '12.000' },
        ],
      }),
      201,
      'create custom-kind draft',
    ) as { id: string };
    const first = await createCustom();
    const posted1 = h.ok(await h.act(tokenA, `journal-entries/${first.id}/post`), 201, 'post first custom') as { entryNo: string };
    const second = await createCustom();
    const posted2 = h.ok(await h.act(tokenA, `journal-entries/${second.id}/post`), 201, 'post second custom') as { entryNo: string };
    expect(posted1.entryNo).toBe('ADJ-2032-0001');
    expect(posted2.entryNo).toBe('ADJ-2032-0002');
    const detail = h.ok(await h.get(tokenA, `journal-entries/${first.id}`), 200, 'custom entry detail') as {
      voucherKind: { id: string; code: string; nameAr: string; nameEn: string | null };
    };
    expect(detail.voucherKind).toMatchObject({ id: created.id, code: 'ADJ', nameAr: 'تسوية', nameEn: 'Adjustment' });
    const filtered = h.ok(
      await h.get(tokenA, `journal-entries?voucherType=JOURNAL&voucherKindId=${created.id}`),
      200,
      'filter by voucher kind',
    ) as { items: { id: string }[] };
    expect(filtered.items.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
    const systemFiltered = h.ok(
      await h.get(tokenA, 'journal-entries?voucherType=JOURNAL'),
      200,
      'filter system journal entries',
    ) as { items: { id: string }[] };
    expect(systemFiltered.items.map((row) => row.id)).toContain(jv1.id);
    expect(systemFiltered.items.map((row) => row.id)).not.toContain(first.id);
    expect(systemFiltered.items.map((row) => row.id)).not.toContain(second.id);
    const kinds = h.ok(await h.get(tokenA, 'journal-voucher-kinds'), 200, 'list voucher kinds') as {
      code: string; isSystem: boolean; usedCount: number;
    }[];
    expect(kinds.filter((row) => row.isSystem).map((row) => row.code)).toEqual(
      expect.arrayContaining(['JOURNAL', 'RECEIPT_VOUCHER', 'PAYMENT_VOUCHER']),
    );
    expect(kinds.find((row) => row.code === 'ADJ')).toMatchObject({ isSystem: false, usedCount: 2 });
    const jv2 = await postManual(tokenA, '2032-02-08', [
      { accountId: accountsA['5204'], debit: '10.000' },
      { accountId: accountsA['1101'], credit: '10.000' },
    ]);
    expect(Number(jv2.entryNo.slice(-6))).toBe(Number(jv1.entryNo.slice(-6)) + 1);
    const [audit] = (await boot.db.query(
      `SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'journal_voucher_kind.create' AND entity_id = ?`,
      [tenantId, created.id],
    )) as { action: string }[];
    expect(audit?.action).toBe('journal_voucher_kind.create');
  });

  it('limits voucher-kind used counts to the reader’s allowed branches', async () => {
    const branchOwner = await register('branch-counts');
    const [branchTenant] = (await boot.db.query(
      `SELECT t.id, c.id AS companyId
        FROM tenants t JOIN companies c ON c.tenant_id = t.id
        WHERE t.name = ?`,
      [`Journal draft branch-counts ${RUN}`],
    )) as { id: bigint; companyId: bigint }[];
    const [mainBranch] = (await boot.db.query(
      "SELECT id FROM branches WHERE tenant_id = ? AND code = 'MAIN'",
      [branchTenant!.id],
    )) as { id: bigint }[];
    const branchMainId = mainBranch!.id.toString();
    const now = new Date();
    const otherBranchResult = (await boot.db.query(
      `INSERT INTO branches
        (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at)
        VALUES (?, ?, 'B2', 'Second branch', 1, ?, ?)`,
      [branchTenant!.id, branchTenant!.companyId, now, now],
    )) as { insertId: bigint };
    const otherBranchId = otherBranchResult.insertId.toString();
    const branchAccounts: Record<string, string> = {};
    await loadAccounts(branchOwner, branchAccounts);
    const customKind = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(branchOwner)).send({
        code: 'BRANCH',
        nameAr: 'فرع',
        prefix: 'BRX',
        startNumber: 1,
        padding: 4,
      }),
      201,
      'create branch-count voucher kind',
    ) as { id: string };
    const createBranchDraft = async (branchId: string, voucherKindId?: string) => {
      const response = await h.api()
        .post('/api/v1/journal-entries')
        .set(h.auth(branchOwner))
        .set('X-Branch-Id', branchId)
        .send({
          entryDate: '2032-02-05',
          ...(voucherKindId ? { voucherKindId } : {}),
          lines: [
            { accountId: branchAccounts['5204'], debit: '10.000' },
            { accountId: branchAccounts['1101'], credit: '10.000' },
          ],
        });
      expect(response.status).toBe(201);
    };
    await createBranchDraft(branchMainId);
    await createBranchDraft(otherBranchId);
    await createBranchDraft(branchMainId, customKind.id);
    await createBranchDraft(otherBranchId, customKind.id);
    const restrictedReader = await addMember(boot.base, branchOwner, {
      email: `journal-draft-branch-reader-${RUN}@test.dev`,
      roleCode: 'VIEWER',
      password: PASS,
      branchIds: [branchMainId],
      defaultBranchId: branchMainId,
    });

    const allBranchKinds = h.ok(
      await h.get(branchOwner, 'journal-voucher-kinds'),
      200,
      'list all-branch voucher kinds',
    ) as { code: string; usedCount: number }[];
    expect(allBranchKinds.find((kind) => kind.code === 'JOURNAL')?.usedCount).toBe(2);
    expect(allBranchKinds.find((kind) => kind.code === 'BRANCH')?.usedCount).toBe(2);

    const allowedBranchKinds = h.ok(
      await h.get(restrictedReader.token, 'journal-voucher-kinds'),
      200,
      'list restricted-reader voucher kinds',
    ) as { code: string; usedCount: number }[];
    expect(allowedBranchKinds.find((kind) => kind.code === 'JOURNAL')?.usedCount).toBe(1);
    expect(allowedBranchKinds.find((kind) => kind.code === 'BRANCH')?.usedCount).toBe(1);
  }, 60_000);

  it('supports configured starts, audits updates, and prevents edits to used numbering fields', async () => {
    const kind = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA)).send({
        code: 'START50', nameAr: 'خمسون', prefix: 'S50', startNumber: 50, padding: 4,
      }),
      201,
      'create start-at-50 kind',
    ) as { id: string };
    const draft = h.ok(
      await h.api().post('/api/v1/journal-entries').set(h.auth(tokenA)).send({
        entryDate: '2032-04-01',
        voucherKindId: kind.id,
        lines: [
          { accountId: accountsA['5204'], debit: '18.000' },
          { accountId: accountsA['1101'], credit: '18.000' },
        ],
      }),
      201,
      'create start-at-50 draft',
    ) as { id: string };
    expect((h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'post start-at-50') as { entryNo: string }).entryNo)
      .toBe('S50-2032-0050');
    const updated = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'خمسون معدّل', isActive: true });
    expect(updated.status).toBe(200);
    const conflict = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'خمسون معدّل', isActive: true, prefix: 'NEW' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.details).toMatchObject({ field: 'prefix' });
    const startConflict = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'خمسون معدّل', isActive: true, startNumber: 51 });
    expect(startConflict.status).toBe(409);
    expect(startConflict.body.error.details).toMatchObject({ field: 'startNumber' });
    const paddingConflict = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'خمسون معدّل', isActive: true, padding: 5 });
    expect(paddingConflict.status).toBe(409);
    expect(paddingConflict.body.error.details).toMatchObject({ field: 'padding' });
    const [audit] = (await boot.db.query(
      `SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'journal_voucher_kind.update' AND entity_id = ?`,
      [tenantId, kind.id],
    )) as { action: string }[];
    expect(audit?.action).toBe('journal_voucher_kind.update');
  });

  it('rejects reserved and duplicate codes, inactive kinds, missing permissions, and cross-tenant use', async () => {
    const reserved = await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
      .send({ code: 'JOURNAL', nameAr: 'محجوز', prefix: 'RS', startNumber: 1, padding: 4 });
    expect(reserved.status).toBe(409);
    expect(reserved.body.error.details).toMatchObject({ field: 'code' });
    const duplicate = await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
      .send({ code: 'ADJ', nameAr: 'مكرر', prefix: 'AD2', startNumber: 1, padding: 4 });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.details).toMatchObject({ field: 'code' });
    const reservedPrefix = await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
      .send({ code: 'JVPREFIX', nameAr: 'بادئة محجوزة', prefix: 'JV', startNumber: 1, padding: 4 });
    expect(reservedPrefix.status).toBe(409);
    expect(reservedPrefix.body.error.details).toMatchObject({ field: 'prefix' });
    const duplicatePrefix = await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
      .send({ code: 'ADJ2', nameAr: 'بادئة مكررة', prefix: 'ADJ', startNumber: 1, padding: 4 });
    expect(duplicatePrefix.status).toBe(409);
    expect(duplicatePrefix.body.error.details).toMatchObject({ field: 'prefix' });
    const editable = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
        .send({ code: 'UPDPREF', nameAr: 'تعديل البادئة', prefix: 'UP', startNumber: 1, padding: 4 }),
      201,
      'create editable prefix kind',
    ) as { id: string };
    const updateDuplicatePrefix = await h.api().put(`/api/v1/journal-voucher-kinds/${editable.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'تعديل البادئة', isActive: true, prefix: 'ADJ' });
    expect(updateDuplicatePrefix.status).toBe(409);
    expect(updateDuplicatePrefix.body.error.details).toMatchObject({ field: 'prefix' });
    const updateReservedPrefix = await h.api().put(`/api/v1/journal-voucher-kinds/${editable.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'تعديل البادئة', isActive: true, prefix: 'JV' });
    expect(updateReservedPrefix.status).toBe(409);
    expect(updateReservedPrefix.body.error.details).toMatchObject({ field: 'prefix' });
    const forbidden = await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(viewerToken))
      .send({ code: 'VIEW', nameAr: 'عرض', prefix: 'VW', startNumber: 1, padding: 4 });
    expect(forbidden.status).toBe(403);
    const viewerUpdate = await h.api().put('/api/v1/journal-voucher-kinds/1').set(h.auth(viewerToken))
      .send({ nameAr: 'محاولة تعديل', isActive: true });
    expect(viewerUpdate.status).toBe(403);
    const kind = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
        .send({ code: 'INACTIVE', nameAr: 'غير نشط', prefix: 'IN', startNumber: 1, padding: 4 }),
      201,
      'create inactive kind',
    ) as { id: string };
    const deactivate = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenA))
      .send({ nameAr: 'غير نشط', isActive: false });
    expect(deactivate.status).toBe(200);
    const inactiveUse = await h.api().post('/api/v1/journal-entries').set(h.auth(tokenA)).send({
      entryDate: '2032-04-02',
      voucherKindId: kind.id,
      lines: [
        { accountId: accountsA['5204'], debit: '5.000' },
        { accountId: accountsA['1101'], credit: '5.000' },
      ],
    });
    expect(inactiveUse.status).toBe(404);
    const tenantBList = h.ok(await h.get(tokenB, 'journal-voucher-kinds'), 200, 'tenant B kinds') as { code: string }[];
    expect(tenantBList.map((row) => row.code)).not.toContain('ADJ');
    const tenantAKinds = h.ok(await h.get(tokenA, 'journal-voucher-kinds'), 200, 'tenant A kinds') as {
      id: string | null; code: string;
    }[];
    const tenantAKindId = tenantAKinds.find((row) => row.code === 'ADJ')!.id!;
    const tenantBUpdate = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`).set(h.auth(tokenB))
      .send({ nameAr: 'محاولة', isActive: true });
    expect(tenantBUpdate.status).toBe(404);
    const tenantBUse = await h.api().post('/api/v1/journal-entries').set(h.auth(tokenB)).send({
      entryDate: '2032-04-02',
      voucherKindId: tenantAKindId,
      lines: [
        { accountId: accountsB['5204'], debit: '5.000' },
        { accountId: accountsB['1101'], credit: '5.000' },
      ],
    });
    expect(tenantBUse.status).toBe(404);
  });

  it('allows an unrelated draft update with its unchanged inactive voucher kind', async () => {
    const kind = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA)).send({
        code: 'INEDIT',
        nameAr: 'نوع غير فعال',
        prefix: 'QZX',
        startNumber: 1,
        padding: 4,
      }),
      201,
      'create kind for inactive draft edit',
    ) as { id: string };
    const draft = h.ok(
      await h.api().post('/api/v1/journal-entries').set(h.auth(tokenA)).send({
        entryDate: '2032-04-03',
        voucherKindId: kind.id,
        lines: [
          { accountId: accountsA['5204'], debit: '8.000' },
          { accountId: accountsA['1101'], credit: '8.000' },
        ],
      }),
      201,
      'create draft for inactive kind edit',
    ) as { id: string };
    const deactivated = await h.api().put(`/api/v1/journal-voucher-kinds/${kind.id}`)
      .set(h.auth(tokenA))
      .send({ nameAr: 'نوع غير فعال', isActive: false });
    expect(deactivated.status).toBe(200);

    const response = await withDocumentEditLock(
      boot.base,
      tokenA,
      'JOURNAL_ENTRY',
      draft.id,
      (holderToken) => h.api()
        .put(`/api/v1/journal-entries/${draft.id}`)
        .set(h.auth(tokenA))
        .set('X-Edit-Lock', holderToken)
        .send({ ...editedBody(accountsA), voucherKindId: kind.id }),
    );
    expect(response.status).toBe(200);
    const updated = h.ok(await h.get(tokenA, `journal-entries/${draft.id}`), 200, 'inactive-kind draft');
    expect(updated.voucherKind).toMatchObject({ id: kind.id, code: 'INEDIT' });
  }, 60_000);

  it('preserves the same-year custom number and allocates a new year-specific number on repost', async () => {
    const kind = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
        .send({ code: 'ROLL', nameAr: 'ترحيل', prefix: 'RL', startNumber: 1, padding: 4 }),
      201,
      'create repost kind',
    ) as { id: string };
    const other = h.ok(
      await h.api().post('/api/v1/journal-voucher-kinds').set(h.auth(tokenA))
        .send({ code: 'OTHER', nameAr: 'آخر', prefix: 'OT', startNumber: 1, padding: 4 }),
      201,
      'create alternate kind',
    ) as { id: string };
    const draft = h.ok(await h.api().post('/api/v1/journal-entries').set(h.auth(tokenA)).send({
      entryDate: '2032-08-01',
      voucherKindId: kind.id,
      lines: [
        { accountId: accountsA['5204'], debit: '7.000' },
        { accountId: accountsA['1101'], credit: '7.000' },
      ],
    }), 201, 'create repost draft') as { id: string };
    const first = h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'post repost draft') as { entryNo: string };
    await h.act(tokenA, `journal-entries/${draft.id}/unpost`, { reason: 'Correct date' });
    const sameYear = h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'same-year repost') as { entryNo: string };
    expect(sameYear.entryNo).toBe(first.entryNo);
    await h.act(tokenA, `journal-entries/${draft.id}/unpost`, { reason: 'Move year' });
    const changedKind = await withDocumentEditLock(boot.base, tokenA, 'JOURNAL_ENTRY', draft.id, (lock) =>
      h.api().put(`/api/v1/journal-entries/${draft.id}`).set(h.auth(tokenA)).set('X-Edit-Lock', lock).send({
        entryDate: '2032-08-02',
        voucherKindId: other.id,
        lines: [
          { accountId: accountsA['5204'], debit: '7.000' },
          { accountId: accountsA['1101'], credit: '7.000' },
        ],
      }),
    );
    expect(changedKind.status).toBe(409);
    expect(changedKind.body.error.details).toMatchObject({ field: 'voucherKindId' });
    const moved = await withDocumentEditLock(boot.base, tokenA, 'JOURNAL_ENTRY', draft.id, (lock) =>
      h.api().put(`/api/v1/journal-entries/${draft.id}`).set(h.auth(tokenA)).set('X-Edit-Lock', lock).send({
        entryDate: '2033-01-05',
        voucherKindId: kind.id,
        lines: [
          { accountId: accountsA['5204'], debit: '7.000' },
          { accountId: accountsA['1101'], credit: '7.000' },
        ],
      }),
    );
    expect(moved.status).toBe(200);
    expect((h.ok(await h.act(tokenA, `journal-entries/${draft.id}/post`), 201, 'cross-year repost') as { entryNo: string }).entryNo)
      .toBe('RL-2033-0001');
  });
});
