/**
 * Phase 22 (ADR-037): incoming and outgoing cheques.
 * Golden results K1–K3 in BUILD_PLAN §18. Real MariaDB + built API. Run `pnpm --filter api build` first.
 */
import 'dotenv/config';
import { Decimal } from 'decimal.js';
import { withDocumentEditLock } from './support/document-locks.js';
import { addMember } from './support/members.js';
import { bootApi, kit, m3, PASS, stopApi, type Booted } from './support/sales-order-kit.js';

const RUN = Date.now().toString(36);

let boot: Booted;
let h: ReturnType<typeof kit>;
let token = '';
let tokenB = '';
let viewerToken = '';
let branchCashierToken = '';
let tenantId: bigint;
let branchB2Id = '';
let bankStatementId = '';
const accounts: Record<string, string> = {};
let customerId = '';
let supplierId = '';

interface Cheque {
  id: string;
  status: string;
  direction: string;
  chequeNo: string;
  dueDate: string;
  amount: string;
  bankAccount: { id: string } | null;
  events: { action: string; undoneAt: string | null; journalEntry: { id: string } | null }[];
}

async function register(prefix: string) {
  const body = h.ok(
    await h.api().post('/api/v1/auth/register').send({
      tenantName: `Cheques ${prefix} ${RUN}`,
      ownerName: 'Owner',
      email: `cheques-${prefix}-${RUN}@test.dev`,
      password: PASS,
    }),
    201,
    `register ${prefix}`,
  );
  return body.accessToken as string;
}

const post = async (path: string, body: object, what: string, status = 201) =>
  h.ok(await h.api().post(`/api/v1/${path}`).set(h.auth(token)).send(body), status, what);

async function postJournal(date: string, lines: object[]) {
  const draft = h.ok(
    await h.api().post('/api/v1/journal-entries').set(h.auth(token)).send({ entryDate: date, lines }),
    201,
    `draft journal ${date}`,
  );
  return h.ok(await h.act(token, `journal-entries/${draft.id}/post`), 201, `post journal ${date}`);
}

const receiptByCheque = async (date: string, amount: string, chequeNo: string, dueDate: string, bankName = 'بنك الإسكان') =>
  h.act(token, 'receipts', {
    receiptDate: date,
    partyType: 'CUSTOMER',
    partyId: customerId,
    amount,
    cheque: { chequeNo, bankName, dueDate },
  });

const paymentByCheque = async (date: string, amount: string, chequeNo: string, dueDate: string) =>
  h.act(token, 'payments', {
    paymentDate: date,
    partyType: 'SUPPLIER',
    partyId: supplierId,
    cashAccountId: accounts['1102'],
    amount,
    cheque: { chequeNo, dueDate },
  });

const chequeOf = async (no: string) => {
  const page = h.ok(await h.get(token, `cheques?q=${no}`), 200, `find ${no}`) as { items: Cheque[] };
  const hit = page.items.find((c) => c.chequeNo === no);
  if (!hit) throw new Error(`cheque ${no} not found`);
  return h.ok(await h.get(token, `cheques/${hit.id}`), 200, `cheque ${no}`) as Cheque;
};

/** Debit minus credit on one account (optionally one party), straight from the ledger. */
async function balance(code: string, partyId?: string) {
  const [row] = (await boot.db.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS b FROM journal_lines l
       JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.journal_entry_id
      WHERE l.tenant_id = ? AND l.account_id = ? ${partyId ? 'AND l.party_id = ?' : ''}`,
    [tenantId, accounts[code], ...(partyId ? [partyId] : [])],
  )) as { b: string }[];
  return m3(row!.b);
}

async function expectBalanced() {
  const tb = await h.get(token, 'reports/trial-balance?from=2031-01-01&to=2032-12-31');
  expect(tb.status).toBe(200);
  expect(tb.body.balanced).toBe(true);
}

beforeAll(async () => {
  boot = await bootApi(3861);
  h = kit(boot.base, `chq-${RUN}`);
  token = await register('a');
  tokenB = await register('b');
  viewerToken = (
    await addMember(boot.base, token, {
      email: `cheques-viewer-${RUN}@test.dev`,
      roleCode: 'VIEWER',
      password: PASS,
    })
  ).token;
  const [tenant] = (await boot.db.query(
    'SELECT t.id, c.id AS companyId FROM tenants t JOIN companies c ON c.tenant_id = t.id WHERE t.name = ?',
    [`Cheques a ${RUN}`],
  )) as { id: bigint; companyId: bigint }[];
  tenantId = tenant!.id;
  const [mainBranch] = (await boot.db.query(
    "SELECT id FROM branches WHERE tenant_id = ? AND code = 'MAIN'",
    [tenantId],
  )) as { id: bigint }[];
  const now = new Date();
  const branchResult = (await boot.db.query(
    'INSERT INTO branches (tenant_id, company_id, code, name_ar, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
    [tenantId, tenant!.companyId, 'B2', 'فرع 2', now, now],
  )) as { insertId: bigint };
  branchB2Id = branchResult.insertId.toString();
  branchCashierToken = (
    await addMember(boot.base, token, {
      email: `cheques-branch-cashier-${RUN}@test.dev`,
      roleCode: 'CASHIER',
      password: PASS,
      defaultBranchId: mainBranch!.id.toString(),
      branchIds: [mainBranch!.id.toString()],
    })
  ).token;
  h.ok(
    await h.api().post('/api/v1/fiscal-years').set(h.auth(token)).send({ code: '2031', startDate: '2031-01-01', endDate: '2031-12-31' }),
    201,
    'year 2031',
  );
  h.ok(
    await h.api().post('/api/v1/fiscal-years').set(h.auth(token)).send({ code: '2032', startDate: '2032-01-01', endDate: '2032-12-31' }),
    201,
    'year 2032',
  );
  const chart = h.ok(await h.get(token, 'accounts'), 200, 'accounts') as { id: string; code: string }[];
  for (const account of chart) accounts[account.code] = account.id;
  await post('bank-accounts', { bankName: 'Arab Bank', accountId: accounts['1102'] }, 'bank account');
  customerId = String(((await post('parties', { code: `C${RUN}`, nameAr: 'عميل الشيكات', partyType: 'CUSTOMER' }, 'customer')) as { id: string }).id);
  supplierId = String(((await post('parties', { code: `S${RUN}`, nameAr: 'مورد الشيكات', partyType: 'SUPPLIER' }, 'supplier')) as { id: string }).id);
}, 90_000);

afterAll(async () => {
  if (boot && h && token) await expectBalanced();
  await stopApi(boot);
});

describe('K1 — incoming cheques: collect and return', () => {
  it('posts received cheques on cheques under collection', async () => {
    expect(accounts['1106']).toBeDefined();
    expect(accounts['2105']).toBeDefined();
    await postJournal('2031-01-02', [
      { accountId: accounts['1103'], debit: '1000.000', partyType: 'CUSTOMER', partyId: customerId },
      { accountId: accounts['4101'], credit: '1000.000' },
    ]);
    h.ok(await receiptByCheque('2031-01-10', '600.000', `CH-100-${RUN}`, '2031-02-15'), 201, 'receipt CH-100');
    h.ok(await receiptByCheque('2031-01-12', '400.000', `CH-101-${RUN}`, '2031-03-01'), 201, 'receipt CH-101');

    expect(await balance('1106')).toBe('1000.000');
    expect(await balance('1103', customerId)).toBe('0.000');
    const ch100 = await chequeOf(`CH-100-${RUN}`);
    expect(ch100.status).toBe('IN_HAND');
    expect(ch100.dueDate).toBe('2031-02-15');
    await expectBalanced();
  });

  it('deposits and collects CH-100 into the bank', async () => {
    const id = (await chequeOf(`CH-100-${RUN}`)).id;
    h.ok(await h.act(token, `cheques/${id}/deposit`, { date: '2031-02-10', bankAccountId: accounts['1102'] }), 201, 'deposit');
    expect(await balance('1106')).toBe('1000.000');
    const collected = h.ok(await h.act(token, `cheques/${id}/collect`, { date: '2031-02-15' }), 201, 'collect') as Cheque;
    expect(collected.status).toBe('COLLECTED');
    expect(await balance('1102')).toBe('600.000');
    expect(await balance('1106')).toBe('400.000');
    await expectBalanced();
  });

  it('returns CH-101 to the customer', async () => {
    const id = (await chequeOf(`CH-101-${RUN}`)).id;
    h.ok(await h.act(token, `cheques/${id}/deposit`, { date: '2031-02-25', bankAccountId: accounts['1102'] }), 201, 'deposit');
    const returned = h.ok(await h.act(token, `cheques/${id}/return`, { date: '2031-03-02', notes: 'insufficient funds' }), 201, 'return') as Cheque;
    expect(returned.status).toBe('RETURNED');
    expect(await balance('1106')).toBe('0.000');
    expect(await balance('1103', customerId)).toBe('400.000');
    await expectBalanced();
  });
});

describe('K2 — outgoing cheque: issue, clear and bank reconciliation', () => {
  it('posts an issued cheque on post-dated cheques payable, then clears it from the bank', async () => {
    await postJournal('2031-01-03', [
      { accountId: accounts['5103'], debit: '900.000' },
      { accountId: accounts['2101'], credit: '900.000', partyType: 'SUPPLIER', partyId: supplierId },
    ]);
    h.ok(await paymentByCheque('2031-01-15', '900.000', `CQ-500-${RUN}`, '2031-02-20'), 201, 'payment CQ-500');
    expect(await balance('2105')).toBe('-900.000');
    expect(await balance('2101', supplierId)).toBe('0.000');

    const cheque = await chequeOf(`CQ-500-${RUN}`);
    expect(cheque.status).toBe('ISSUED');
    expect(cheque.bankAccount?.id).toBe(accounts['1102']);
    h.ok(await h.act(token, `cheques/${cheque.id}/clear`, { date: '2031-02-20' }), 201, 'clear');
    expect(await balance('2105')).toBe('0.000');
    expect(await balance('1102')).toBe('-300.000');

    const bank = (h.ok(await h.get(token, 'bank-accounts'), 200, 'bank accounts') as { id: string; accountId: string }[]).find(
      (b) => String(b.accountId) === accounts['1102'],
    )!;
    const statement = h.ok(
      await h.api().post('/api/v1/bank-statements').set(h.auth(token)).send({
        bankAccountId: bank.id,
        startDate: '2031-02-01',
        endDate: '2031-02-28',
        openingBalance: '0.000',
        closingBalance: '-300.000',
      }),
      201,
      'statement',
    ) as { id: string; outstandingPayments: { amount: string; entryDate: string }[] };
    bankStatementId = statement.id;
    expect(statement.outstandingPayments).toEqual(
      expect.arrayContaining([expect.objectContaining({ amount: '-900.000', entryDate: '2031-02-20' })]),
    );
    await expectBalanced();
  });
});

describe('K3 — rejections and undo', () => {
  it('refuses moves out of order and duplicate numbers', async () => {
    const res = await receiptByCheque('2031-03-05', '50.000', `CH-200-${RUN}`, '2031-04-01');
    h.ok(res, 201, 'receipt CH-200');
    const ch200 = await chequeOf(`CH-200-${RUN}`);
    expect(h.err(await h.act(token, `cheques/${ch200.id}/collect`, { date: '2031-03-06' }))).toEqual([409, 'CHEQUE_INVALID_STATUS']);
    expect(h.err(await h.act(token, `cheques/${ch200.id}/clear`, { date: '2031-03-06' }))).toEqual([409, 'CHEQUE_INVALID_STATUS']);
    const cleared = await chequeOf(`CQ-500-${RUN}`);
    expect(h.err(await h.act(token, `cheques/${cleared.id}/clear`, { date: '2031-03-06' }))).toEqual([409, 'CHEQUE_INVALID_STATUS']);
    expect(h.err(await receiptByCheque('2031-03-05', '10.000', `CH-200-${RUN}`, '2031-04-01'))).toEqual([409, 'CHEQUE_DUPLICATE']);
    // Same number from another drawee bank is a different cheque.
    h.ok(await receiptByCheque('2031-03-05', '10.000', `CH-200-${RUN}`, '2031-04-01', 'البنك العربي'), 201, 'other bank');
    expect(h.err(await receiptByCheque('2031-03-05', '10.000', `CH-300-${RUN}`, '2031-02-30'))).toEqual([400, 'VALIDATION']);
    expect(h.err(await h.act(token, 'receipts', {
      receiptDate: '2031-03-05', partyType: 'CUSTOMER', partyId: customerId, amount: '5.000',
      cheque: { chequeNo: `CH-301-${RUN}`, dueDate: '2031-04-01' },
    }))).toEqual([400, 'VALIDATION']);
    expect(h.err(await h.act(token, 'payments', {
      paymentDate: '2031-03-05', expenseAccountId: accounts['5103'], cashAccountId: accounts['1102'], amount: '5.000',
      cheque: { chequeNo: `CQ-301-${RUN}`, dueDate: '2031-04-01' },
    }))).toEqual([400, 'VALIDATION']);
    expect(h.err(await h.act(token, 'payments', {
      paymentDate: '2031-03-05', partyType: 'SUPPLIER', partyId: supplierId, cashAccountId: accounts['1101'], amount: '5.000',
      cheque: { chequeNo: `CQ-302-${RUN}`, dueDate: '2031-04-01' },
    }))[0]).toBe(400);
    await expectBalanced();
  });

  it('undoes a collection and refuses reversing a voucher whose cheque moved', async () => {
    const res = await receiptByCheque('2031-03-10', '70.000', `CH-400-${RUN}`, '2031-03-20');
    const receipt = h.ok(res, 201, 'receipt CH-400') as { id: string };
    const ch = await chequeOf(`CH-400-${RUN}`);
    const bankBefore = await balance('1102');
    h.ok(await h.act(token, `cheques/${ch.id}/deposit`, { date: '2031-03-15', bankAccountId: accounts['1102'] }), 201, 'deposit');
    h.ok(await h.act(token, `cheques/${ch.id}/collect`, { date: '2031-03-20' }), 201, 'collect');
    expect(h.err(await h.act(token, `receipts/${receipt.id}/reverse`, { reversalDate: '2031-03-21' }))).toEqual([409, 'CHEQUE_INVALID_STATUS']);

    const undone = h.ok(await h.act(token, `cheques/${ch.id}/undo`, { date: '2031-03-21' }), 201, 'undo collect') as Cheque;
    expect(undone.status).toBe('DEPOSITED');
    expect(await balance('1102')).toBe(bankBefore);
    // A step redone after its undo posts a new entry; a step dated before the previous one is refused.
    expect(h.err(await h.act(token, `cheques/${ch.id}/collect`, { date: '2031-03-14' }))).toEqual([400, 'VALIDATION']);
    h.ok(await h.act(token, `cheques/${ch.id}/collect`, { date: '2031-03-21' }), 201, 'collect again');
    expect(await balance('1102')).toBe(m3(Number(bankBefore) + 70));
    h.ok(await h.act(token, `cheques/${ch.id}/undo`, { date: '2031-03-21' }), 201, 'undo collect again');
    const undone2 = h.ok(await h.act(token, `cheques/${ch.id}/undo`, { date: '2031-03-21' }), 201, 'undo deposit') as Cheque;
    expect(undone2.status).toBe('IN_HAND');
    expect(undone2.bankAccount).toBeNull();
    expect(h.err(await h.act(token, `cheques/${ch.id}/undo`, { date: '2031-03-21' }))).toEqual([409, 'CHEQUE_INVALID_STATUS']);

    h.ok(await h.act(token, `receipts/${receipt.id}/reverse`, { reversalDate: '2031-03-22' }), 201, 'reverse receipt');
    const cancelled = await chequeOf(`CH-400-${RUN}`);
    expect(cancelled.status).toBe('CANCELLED');
    // The number is free again once its cheque is cancelled.
    h.ok(await receiptByCheque('2031-03-23', '70.000', `CH-400-${RUN}`, '2031-04-20'), 201, 're-use CH-400');
    await expectBalanced();
  });
});

describe('concurrency, listing, reports and isolation', () => {
  it('collects a cheque once under two concurrent requests', async () => {
    h.ok(await receiptByCheque('2031-04-01', '30.000', `CH-600-${RUN}`, '2031-04-10'), 201, 'receipt CH-600');
    const ch = await chequeOf(`CH-600-${RUN}`);
    h.ok(await h.act(token, `cheques/${ch.id}/deposit`, { date: '2031-04-05', bankAccountId: accounts['1102'] }), 201, 'deposit');
    const before = await balance('1102');
    const results = await Promise.all([
      h.act(token, `cheques/${ch.id}/collect`, { date: '2031-04-10' }),
      h.act(token, `cheques/${ch.id}/collect`, { date: '2031-04-10' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('CHEQUE_INVALID_STATUS');
    expect(await balance('1102')).toBe(m3(Number(before) + 30));
    await expectBalanced();
  });

  it('lists and exports outstanding cheques by due date', async () => {
    const open = h.ok(await h.get(token, 'cheques?open=true&direction=INCOMING'), 200, 'open') as {
      items: Cheque[];
      total: number;
      totalAmount: string;
    };
    expect(open.items.every((c) => ['IN_HAND', 'DEPOSITED'].includes(c.status))).toBe(true);
    const dues = open.items.map((c) => c.dueDate);
    expect([...dues].sort()).toEqual(dues);
    const report = h.ok(await h.get(token, 'cheques/outstanding?dueTo=2031-04-30'), 200, 'report') as {
      items: Cheque[];
      incomingTotal: string;
      outgoingTotal: string;
    };
    expect(report.items.every((c) => c.dueDate <= '2031-04-30')).toBe(true);
    expect(report.outgoingTotal).toBe('0.000');
    for (const format of ['pdf', 'xlsx']) {
      const file = await h.get(token, `cheques/outstanding?format=${format}`).buffer(true);
      expect(file.status).toBe(200);
    }
  });

  it('keeps tenant B out of tenant A cheques', async () => {
    const ch = await chequeOf(`CH-100-${RUN}`);
    expect((await h.get(tokenB, `cheques/${ch.id}`)).status).toBe(404);
    expect((h.ok(await h.get(tokenB, 'cheques'), 200, 'B list') as { total: number }).total).toBe(0);
    expect(h.err(await h.act(tokenB, `cheques/${ch.id}/undo`, { date: '2031-03-01' }))[0]).toBe(404);
    expect(h.err(await h.act(tokenB, `cheques/${ch.id}/return`, { date: '2031-03-01' }))[0]).toBe(404);
  });

  it('needs an Idempotency-Key on every movement', async () => {
    const ch = await chequeOf(`CH-200-${RUN}`);
    const res = await h.api().post(`/api/v1/cheques/${ch.id}/deposit`).set(h.auth(token)).send({ date: '2031-04-01', bankAccountId: accounts['1102'] });
    expect(res.status).toBe(400);
  });
});

describe('voucher unposting', () => {
  it('refuses cancelled-only allocation history and a reversed voucher', async () => {
    const receipt = h.ok(
      await h.act(token, 'receipts', {
        receiptDate: '2031-05-13',
        partyType: 'CUSTOMER',
        partyId: customerId,
        cashAccountId: accounts['1102'],
        amount: '40.000',
      }),
      201,
      'create allocated receipt',
    ) as { id: string };
    const [receiptRow] = (await boot.db.query(
      'SELECT company_id AS companyId FROM receipts WHERE tenant_id = ? AND id = ?',
      [tenantId, receipt.id],
    )) as { companyId: bigint }[];
    await boot.db.query(
      `INSERT INTO allocations
         (tenant_id, company_id, receipt_id, party_type, party_id, document_type, document_id,
          amount, cancelled_at)
       VALUES (?, ?, ?, 'CUSTOMER', ?, 'SALES_INVOICE', 1, 1.000, NOW(3))`,
      [tenantId, receiptRow!.companyId, receipt.id, customerId],
    );
    expect(
      h.err(await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Correct allocated receipt' })),
    ).toEqual([409, 'VOUCHER_HAS_ALLOCATIONS']);

    const reversed = h.ok(
      await h.act(token, 'receipts', {
        receiptDate: '2031-05-14',
        partyType: 'CUSTOMER',
        partyId: customerId,
        cashAccountId: accounts['1102'],
        amount: '41.000',
      }),
      201,
      'create reversed receipt',
    ) as { id: string };
    h.ok(
      await h.act(token, `receipts/${reversed.id}/reverse`, { reversalDate: '2031-05-15' }),
      201,
      'reverse receipt',
    );
    expect(
      h.err(await h.act(token, `receipts/${reversed.id}/unpost`, { reason: 'Correct reversed receipt' })),
    ).toEqual([409, 'CONFLICT']);
    await expectBalanced();
  });

  it('requires treasury.unpost and hides another tenant voucher', async () => {
    const receipt = h.ok(
      await h.act(token, 'receipts', {
        receiptDate: '2031-05-16',
        partyType: 'CUSTOMER',
        partyId: customerId,
        cashAccountId: accounts['1102'],
        amount: '42.000',
      }),
      201,
      'create permission-test receipt',
    ) as { id: string };
    expect(
      h.err(await h.act(viewerToken, `receipts/${receipt.id}/unpost`, { reason: 'Correct receipt' }))[0],
    ).toBe(403);
    expect(
      h.err(await h.act(tokenB, `receipts/${receipt.id}/unpost`, { reason: 'Correct receipt' }))[0],
    ).toBe(404);
    expect(
      h.err(await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'no' })),
    ).toEqual([400, 'VALIDATION']);
    await expectBalanced();
  });

  it('refuses to unpost a cheque after it leaves IN_HAND', async () => {
    const receipt = h.ok(
      await receiptByCheque('2031-05-17', '43.000', `CH-UNPOST-ADVANCED-${RUN}`, '2031-06-01'),
      201,
      'create advanced cheque receipt',
    ) as { id: string };
    const cheque = await chequeOf(`CH-UNPOST-ADVANCED-${RUN}`);
    h.ok(
      await h.act(token, `cheques/${cheque.id}/deposit`, {
        date: '2031-05-18',
        bankAccountId: accounts['1102'],
      }),
      201,
      'deposit cheque',
    );
    expect(
      h.err(await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Correct advanced cheque' })),
    ).toEqual([409, 'CHEQUE_INVALID_STATUS']);
    await expectBalanced();
  });

  it('unposts and reposts a party-less payment with a new expense account and amount', async () => {
    const before = h.ok(
      await h.get(token, 'reports/trial-balance?from=2031-01-01&to=2031-12-31'),
      200,
      'trial balance before payment',
    ) as { rows: { code: string; totalDebit: string }[]; balanced: boolean };
    const priorExpense = new Decimal(before.rows.find((row) => row.code === '5201')?.totalDebit ?? 0);
    const priorNewExpense = new Decimal(before.rows.find((row) => row.code === '5204')?.totalDebit ?? 0);
    const payment = h.ok(
      await h.act(token, 'payments', {
        paymentDate: '2031-05-19',
        cashAccountId: accounts['1102'],
        expenseAccountId: accounts['5201'],
        amount: '80.000',
      }),
      201,
      'create party-less payment',
    ) as { id: string; paymentNo: string };
    h.ok(
      await h.act(token, `payments/${payment.id}/unpost`, { reason: 'Move the expense account' }),
      201,
      'unpost party-less payment',
    );
    const update = await withDocumentEditLock(
      boot.base,
      token,
      'PAYMENT',
      payment.id,
      (holderToken) => h.api()
        .put(`/api/v1/payments/${payment.id}`)
        .set(h.auth(token))
        .set('X-Edit-Lock', holderToken)
        .send({
          voucherDate: '2031-05-20',
          amount: '95.500',
          expenseAccountId: accounts['5204'],
        }),
    );
    expect(update.status).toBe(200);
    const reposted = h.ok(
      await h.act(token, `payments/${payment.id}/post`),
      201,
      'repost party-less payment',
    ) as { paymentNo: string };
    expect(reposted.paymentNo).toBe(payment.paymentNo);
    const after = h.ok(
      await h.get(token, 'reports/trial-balance?from=2031-01-01&to=2031-12-31'),
      200,
      'trial balance after payment',
    ) as { rows: { code: string; totalDebit: string }[]; balanced: boolean };
    expect(after.balanced).toBe(true);
    expect(new Decimal(after.rows.find((row) => row.code === '5201')?.totalDebit ?? 0).eq(priorExpense)).toBe(true);
    expect(
      new Decimal(after.rows.find((row) => row.code === '5204')?.totalDebit ?? 0).eq(priorNewExpense.plus('95.500')),
    ).toBe(true);
    await expectBalanced();
  });

  it('refuses to repost a numbered receipt into reconciled bank coverage', async () => {
    await boot.db.query(
      "UPDATE bank_statements SET status = 'RECONCILED' WHERE tenant_id = ? AND id = ?",
      [tenantId, bankStatementId],
    );
    const receipt = h.ok(
      await h.act(token, 'receipts', {
        receiptDate: '2031-05-23',
        partyType: 'CUSTOMER',
        partyId: customerId,
        cashAccountId: accounts['1102'],
        amount: '25.000',
      }),
      201,
      'create receipt outside reconciled coverage',
    ) as { id: string };
    h.ok(
      await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Move receipt into reconciled coverage' }),
      201,
      'unpost receipt',
    );
    const updateDate = (voucherDate: string) =>
      withDocumentEditLock(
        boot.base,
        token,
        'RECEIPT',
        receipt.id,
        (holderToken) =>
          h.api()
            .put(`/api/v1/receipts/${receipt.id}`)
            .set(h.auth(token))
            .set('X-Edit-Lock', holderToken)
            .send({ voucherDate, amount: '25.000' }),
      );
    expect((await updateDate('2031-02-15')).status).toBe(200);
    expect(h.err(await h.act(token, `receipts/${receipt.id}/post`))).toEqual([409, 'CONFLICT']);
    const [stillDraft] = (await boot.db.query(
      'SELECT status FROM receipts WHERE tenant_id = ? AND id = ?',
      [tenantId, receipt.id],
    )) as { status: string }[];
    expect(stillDraft!.status).toBe('DRAFT');

    expect((await updateDate('2031-05-23')).status).toBe(200);
    h.ok(await h.act(token, `receipts/${receipt.id}/post`), 201, 'repost outside reconciled coverage');
    await expectBalanced();
  });

  it('updates the linked draft journal date when a voucher moves to another year', async () => {
    const receipt = h.ok(
      await h.act(token, 'receipts', {
        receiptDate: '2031-06-11',
        partyType: 'CUSTOMER',
        partyId: customerId,
        cashAccountId: accounts['1102'],
        amount: '14.000',
      }),
      201,
      'create cross-year draft receipt',
    ) as { id: string };
    h.ok(
      await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Move receipt into next year' }),
      201,
      'unpost receipt',
    );
    const update = await withDocumentEditLock(
      boot.base,
      token,
      'RECEIPT',
      receipt.id,
      (holderToken) =>
        h.api()
          .put(`/api/v1/receipts/${receipt.id}`)
          .set(h.auth(token))
          .set('X-Edit-Lock', holderToken)
          .send({ voucherDate: '2032-02-03', amount: '14.000' }),
    );
    expect(update.status).toBe(200);
    const [entry] = (await boot.db.query(
      `SELECT e.entry_date AS entryDate, r.receipt_date AS receiptDate
       FROM receipts r JOIN journal_entries e
         ON e.tenant_id = r.tenant_id AND e.id = r.journal_entry_id
       WHERE r.tenant_id = ? AND r.id = ?`,
      [tenantId, receipt.id],
    )) as { entryDate: Date; receiptDate: Date }[];
    expect(new Date(entry!.entryDate).toISOString().slice(0, 10)).toBe('2032-02-03');
    expect(new Date(entry!.receiptDate).toISOString().slice(0, 10)).toBe('2032-02-03');
    await expectBalanced();
  });

  it('keeps a draft cheque out of outstanding lists and updates it before reposting', async () => {
    const chequeNo = `CH-UNPOST-${RUN}`;
    const receipt = h.ok(
      await receiptByCheque('2031-05-10', '80.000', chequeNo, '2031-06-15'),
      201,
      'create receipt for unposting',
    ) as { id: string; receiptNo: string };
    const cheque = await chequeOf(chequeNo);
    for (const kind of ['receipts', 'payments']) {
      const amendRoute = await h.api()
        .post(`/api/v1/${kind}/${receipt.id}/amend`)
        .set(h.auth(token))
        .send({ voucherDate: '2031-05-10', amount: '80.000' });
      expect(amendRoute.status).toBe(404);
    }
    expect(
      h.err(
        await h.act(token, `receipts/${receipt.id}/unpost`, {}),
      ),
    ).toEqual([400, 'VALIDATION']);
    expect(
      h.err(
        await h.act(viewerToken, `receipts/${receipt.id}/unpost`, { reason: 'Correct receipt amount' }),
      )[0],
    ).toBe(403);
    expect(
      h.err(
        await h.act(tokenB, `receipts/${receipt.id}/unpost`, { reason: 'Correct receipt amount' }),
      )[0],
    ).toBe(404);
    const draft = h.ok(
      await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Correct receipt amount' }),
      201,
      'unpost receipt',
    ) as { status: string; receiptNo: string };
    expect(draft).toMatchObject({ status: 'DRAFT', receiptNo: receipt.receiptNo });

    const [journalEntry] = (await boot.db.query(
      'SELECT journal_entry_id AS journalEntryId FROM receipts WHERE tenant_id = ? AND id = ?',
      [tenantId, receipt.id],
    )) as { journalEntryId: bigint }[];
    const journalEntryId = journalEntry!.journalEntryId.toString();
    expect(
      h.err(await h.act(token, `journal-entries/${journalEntryId}/post`, {})),
    ).toEqual([409, 'REVERSE_VIA_DOCUMENT']);
    const journalUpdate = await withDocumentEditLock(
      boot.base,
      token,
      'JOURNAL_ENTRY',
      journalEntryId,
      (holderToken) =>
        h.api()
          .put(`/api/v1/journal-entries/${journalEntryId}`)
          .set(h.auth(token))
          .set('X-Edit-Lock', holderToken)
          .send({
            entryDate: '2031-05-10',
            lines: [
              { accountId: accounts['1103'], debit: '1.000' },
              { accountId: accounts['4101'], credit: '1.000' },
            ],
          }),
    );
    expect(h.err(journalUpdate)).toEqual([409, 'REVERSE_VIA_DOCUMENT']);
    expect(
      h.err(await h.api().delete(`/api/v1/journal-entries/${journalEntryId}`).set(h.auth(token))),
    ).toEqual([409, 'REVERSE_VIA_DOCUMENT']);

    expect(
      h.err(
        await h.act(token, `cheques/${cheque.id}/deposit`, {
          date: '2031-05-11',
          bankAccountId: accounts['1102'],
        }),
      ),
    ).toEqual([409, 'VOUCHER_NOT_POSTED']);
    expect(
      h.err(await h.act(token, `receipts/${receipt.id}/allocations`, { auto: true })),
    ).toEqual([409, 'VOUCHER_NOT_POSTED']);
    expect(
      h.err(await h.act(token, `receipts/${receipt.id}/reverse`, { reversalDate: '2031-05-11' })),
    ).toEqual([409, 'VOUCHER_NOT_POSTED']);
    const open = h.ok(
      await h.get(token, 'cheques?open=true&direction=INCOMING'),
      200,
      'open cheques after unposting',
    ) as { items: Cheque[] };
    expect(open.items.some((item) => item.chequeNo === chequeNo)).toBe(false);

    const update = await withDocumentEditLock(
      boot.base,
      token,
      'RECEIPT',
      receipt.id,
      (holderToken) =>
        h.api()
          .put(`/api/v1/receipts/${receipt.id}`)
          .set(h.auth(token))
          .set('X-Edit-Lock', holderToken)
          .send({ voucherDate: '2031-05-12', amount: '125.000' }),
    );
    expect(update.status).toBe(200);
    const reposted = h.ok(
      await h.act(token, `receipts/${receipt.id}/post`),
      201,
      'repost updated receipt',
    ) as { status: string; receiptNo: string; amount: string };
    expect(reposted).toMatchObject({ status: 'POSTED', receiptNo: receipt.receiptNo, amount: '125' });
    const updatedCheque = await chequeOf(chequeNo);
    expect(m3(updatedCheque.amount)).toBe('125.000');
    h.ok(
      await h.act(token, `cheques/${updatedCheque.id}/deposit`, {
        date: '2031-05-13',
        bankAccountId: accounts['1102'],
      }),
      201,
      'deposit updated cheque',
    );
    await expectBalanced();
  });

  it('checks the voucher branch before refusing a draft cheque action', async () => {
    const chequeNo = `CH-BRANCH-${RUN}`;
    const receiptResponse = await h.api()
      .post('/api/v1/receipts')
      .set(h.auth(token))
      .set('X-Branch-Id', branchB2Id)
      .set('Idempotency-Key', `chq-branch-${RUN}`)
      .send({
        receiptDate: '2031-05-22',
        partyType: 'CUSTOMER',
        partyId: customerId,
        amount: '18.000',
        cheque: { chequeNo, dueDate: '2031-06-15', bankName: 'Branch Bank' },
      });
    const receipt = h.ok(receiptResponse, 201, 'branch cheque receipt') as { id: string };
    const cheque = await chequeOf(chequeNo);
    h.ok(await h.act(token, `receipts/${receipt.id}/unpost`, { reason: 'Correct branch cheque' }), 201, 'unpost branch receipt');
    expect(
      h.err(
        await h.act(branchCashierToken, `cheques/${cheque.id}/deposit`, {
          date: '2031-05-23',
          bankAccountId: accounts['1102'],
        }),
      ),
    ).toEqual([403, 'BRANCH_NOT_ALLOWED']);
  });
});
