import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { connectTestDatabase } from './helpers/testDatabase.js';
import { getCompanyLoans } from '../src/controllers/reportController.js';
import { VALID_COMPANY_IDS } from '../src/config/companies.js';
import Account from '../src/models/Account.js';
import Category from '../src/models/Category.js';
import Transaction from '../src/models/Transaction.js';
import { allLedgersExcel, allLedgersPdf } from '../src/services/allLedgerExport.js';
import { buildAllLedgers } from '../src/services/allLedgerService.js';
import { buildCompanyLoans, partyOf } from '../src/services/companyLoanService.js';

const period = { from: '2026-02-01', to: '2026-03-31' };
const at = {};
const ledgerOf = (report, name) => report.groups.flatMap((g) => g.ledgers).find((l) => l.name === name);
const figures = (l) => [l.start, l.totals[5], l.totals[6], l.end];

before(async () => {
  await connectTestDatabase();
  await Promise.all([Account, Category, Transaction].map((model) => model.deleteMany({ companyId: { $in: VALID_COMPANY_IDS } })));
  const add = async (model, fields) => (await model.collection.insertOne({ createdAt: new Date(), updatedAt: new Date(), isActive: true, ...fields })).insertedId;
  for (const companyId of ['old-street', 'homewards']) {
    const loan = await add(Category, { companyId, name: 'Loan', type: 'TRANSFER', isMainHead: true });
    const sub = (name) => add(Category, { companyId, name, type: 'TRANSFER', parentCategoryId: loan });
    at[companyId] = { loan, bank: await add(Account, { companyId, name: 'Main Account', accountType: 'BANK', openingBalance: 0 }), cash: await add(Account, { companyId, name: 'Cash Box', accountType: 'CASH', openingBalance: 0 }), intra: await sub('Intra Company Loan'), sample: await sub('Sample Trading Ltd'), director: await sub('Director Loan'), saving: await sub('Old Street Holdings Savings') };
  }
  let n = 0;
  const tx = (companyId, day, direction, amount, sub, narration, extra = {}) => {
    const c = at[companyId];
    const names = { intra: 'Intra Company Loan', sample: 'Sample Trading Ltd', director: 'Director Loan', saving: 'Old Street Holdings Savings' };
    return add(Transaction, {
      companyId, voucherNo: `V-${++n}`, transactionDate: new Date(`${day}T00:00:00Z`), direction, amount, head: 'Loan', subHead: names[sub], headId: c.loan, subHeadId: c[sub], categoryId: c[sub],
      transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE', accountId: c.bank, status: 'POSTED', isDeleted: false, narration, ...extra,
    });
  };
  const jv = { accountId: null, transactionType: 'JV' };
  // Brought forward: the words are only on the other side of the JV.
  await tx('old-street', '2026-01-31', 'IN', 500, 'intra', 'Global Standard Properties Ltd', { ...jv, gvKind: 'INCOME', voucherNo: 'JV-1' });
  await tx('old-street', '2026-01-31', 'OUT', 500, 'intra', 'Global Standard Properties Ltd', { ...jv, gvKind: 'EXPENSE', voucherNo: 'JV-1', head: 'Admin Expenses', subHead: 'Property Cost b/f', headId: null, subHeadId: null, categoryId: null });
  await tx('old-street', '2026-01-31', 'IN', 90, 'sample', 'Opening balance b/f 31/01/2026 - Sample Trading Ltd', { ...jv, gvKind: 'INCOME', voucherNo: 'JV-2' });
  await tx('old-street', '2026-02-10', 'OUT', 700, 'intra', 'Global Standard Properties Ltd');
  await tx('old-street', '2026-04-10', 'OUT', 9999, 'intra', 'Global Standard Properties Ltd'); // after the period
  await tx('old-street', '2026-02-11', 'OUT', 30, 'intra', 'Homeward Properties Ltd');
  await tx('old-street', '2026-03-01', 'IN', 10, 'intra', 'Payment from HOMEWARDS PROPERTIES LIMITED');
  await tx('old-street', '2026-02-12', 'IN', 25, 'sample', 'Sample Trading Ltd');
  await tx('old-street', '2026-02-13', 'OUT', 5, 'intra', 'Faster payment to Sample Trading Limited');
  await tx('old-street', '2026-02-14', 'IN', 77, 'intra', 'A Person');
  await tx('old-street', '2026-02-15', 'OUT', 1000, 'director', 'Director Name Ltd');
  await tx('old-street', '2026-01-31', 'IN', 4000, 'director', "Opening balance b/f 31/01/2026 - Director's account", { ...jv, gvKind: 'OTHER', voucherNo: 'JV-3' });
  await tx('old-street', '2026-01-10', 'IN', 60, 'intra', 'Settled Trading Ltd');
  await tx('old-street', '2026-01-20', 'OUT', 60, 'intra', 'Settled Trading Ltd');
  await tx('old-street', '2026-02-16', 'OUT', 1000, 'saving', 'Old Street Holdings Savings');
  await tx('old-street', '2026-02-17', 'OUT', 1000, 'intra', 'Homeward Properties Ltd', { isDeleted: true });
  await tx('old-street', '2026-02-18', 'OUT', 40, 'intra', 'Cash for office', { transactionType: 'TRANSFER', head: 'Transfer', subHead: '', headId: null, subHeadId: null, categoryId: null, counterAccountId: at['old-street'].cash });
  await tx('homewards', '2026-02-11', 'IN', 30, 'intra', 'Old Street Holdings Ltd');
});
after(() => mongoose.disconnect());

test('NAMES: the company is found however it is written', () => {
  const party = (narration, subHead = 'Intra Company Loan', companyId = 'old-street') => { const p = partyOf({ narration, subHead }, companyId); return p && `${p.kind}:${p.name}`; };
  assert.equal(party('Homeward Properties Ltd'), 'own:Homewards Properties Ltd');
  assert.equal(party('BEST STANDARD'), 'own:Best Standard Properties Ltd');
  assert.equal(party('loan to sk hamilton'), 'own:SK Hamilton Holdings Ltd');
  assert.equal(party('Mile End Road Ltd'), 'own:Mile End Road Ltd');
  assert.equal(party('OLD STREET HOLDINGS LTD', 'Intra Company Loan', 'homewards'), 'own:Old Street Holdings Ltd');
  assert.equal(party('Opening balance b/f 31/01/2026 - Sample Trading Ltd'), 'other:Sample Trading Ltd');
  assert.equal(party('26 Sample Road Ltd'), 'other:26 Sample Road Ltd');
  assert.equal(party('Anything', 'Sample Trading Ltd'), 'other:Sample Trading Ltd');
  assert.equal(party('A Person'), 'person:A Person');
  assert.equal(party(''), 'person:No name written');
  assert.equal(party('Some Person', 'Director Loan'), 'director:Director Loan');
  assert.equal(party('Director loan', 'Loan'), 'director:Director Loan');
  assert.equal(party('Loan', 'A Family Member'), 'person:A Family Member');
  for (const name of ['Funding Circle', 'Capital on Tap', 'Remortgage', 'Reserves b/f (not a loan)', 'HMRC balance owed b/f', 'Accruals b/f', 'Sundry Creditors b/f']) assert.equal(party(name, name), null, name);
  assert.equal(party('', 'Old Street Holdings Savings', 'homewards'), null);
});

test('BALANCES: opening, received, paid and closing with each company', async () => {
  const report = await buildCompanyLoans('old-street', period);
  assert.deepEqual(figures(ledgerOf(report, 'Global Standard Properties Ltd')), [500, 0, 700, -200]);
  assert.equal(ledgerOf(report, 'Global Standard Properties Ltd').position, 'They owe us £200.00');
  assert.deepEqual(figures(ledgerOf(report, 'Homewards Properties Ltd')), [0, 10, 30, -20]);
  assert.deepEqual(figures(ledgerOf(report, 'Sample Trading Ltd')), [90, 25, 5, 110]);
  assert.equal(ledgerOf(report, 'Sample Trading Ltd').position, 'We owe them £110.00');
  assert.deepEqual(report.groups.map((g) => [g.name, g.ledgers.length]), [['All loans', 5]]);
  // One list: our companies, the director, then the rest. No loan, or one settled before the period, is not listed.
  assert.deepEqual(report.groups[0].ledgers.map((l) => l.name), ['Global Standard Properties Ltd', 'Homewards Properties Ltd', 'Director Loan', 'A Person', 'Sample Trading Ltd']);
  assert.deepEqual(figures(ledgerOf(report, 'Director Loan')), [4000, 0, 1000, 3000]);
  assert.equal(report.groups[0].total.amount, 2967);
});

test('OPENING: a balance brought forward inside the period is the opening balance, not a loan received', async () => {
  const report = await buildCompanyLoans('old-street', { from: '2026-01-01', to: '2026-03-31' });
  const ledger = ledgerOf(report, 'Global Standard Properties Ltd');
  assert.deepEqual(figures(ledger), [500, 0, 700, -200]);
  assert.match(ledger.note, /includes £500\.00 owed to Global Standard Properties Ltd, brought forward on 31\/01\/2026 \(JV-1\)/);
  assert.equal(ledger.count, 1);
  // The closing balance does not depend on where the period starts.
  const later = await buildCompanyLoans('old-street', { from: '2026-03-01', to: '2026-03-31' });
  assert.deepEqual(figures(ledgerOf(later, 'Homewards Properties Ltd')), [-30, 10, 0, -20]);
});

test('CHECK: the other company\'s own records are compared', async () => {
  const report = await buildCompanyLoans('old-street', period);
  assert.equal(ledgerOf(report, 'Homewards Properties Ltd').check, 'Differ by £10.00');
  assert.equal(ledgerOf(report, 'Global Standard Properties Ltd').check, 'Not entered yet');
  assert.equal(ledgerOf(await buildCompanyLoans('homewards', { from: '2026-02-01', to: '2026-02-28' }), 'Old Street Holdings Ltd').check, 'Agree');
  const alone = await buildCompanyLoans('old-street', period, { allowed: ['old-street'] });
  assert.equal(ledgerOf(alone, 'Homewards Properties Ltd').check, '');
});

test('ALL: every company in one report, but only those the user may see', async () => {
  const report = await buildCompanyLoans('old-street', { ...period, all: '1' });
  assert.deepEqual(report.groups.map((g) => g.name), ['Old Street Holdings Ltd', 'Homewards Properties Ltd']);
  assert.match(report.note, /No loan is entered in this period for: Best Standard Properties Ltd/);
  const out = {};
  const res = { status(code) { out.status = code; return res; }, json(body) { out.body = body; return res; } };
  await getCompanyLoans({ companyId: 'homewards', query: { ...period, all: '1' }, user: { allowedCompanies: ['homewards'] } }, res);
  assert.ok(out.body.data.groups.every((g) => g.companyId === 'homewards'));
  await getCompanyLoans({ companyId: 'homewards', query: { from: 'x' }, user: {} }, res);
  assert.equal(out.status, 400);
});

test('FILES: PDF and Excel are made, and the Excel formulas carry the same figures', async () => {
  for (const all of ['', '1']) {
    const report = await buildCompanyLoans('old-street', { ...period, all });
    assert.equal((await allLedgersPdf(report)).subarray(0, 5).toString(), '%PDF-');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await allLedgersExcel(report));
    const rows = [];
    wb.worksheets[0].eachRow((row) => rows.push(row.values.slice(1).map((v) => (v?.formula ? v.result ?? 0 : v))));
    assert.deepEqual(rows.find((r) => r[0] === 'Global Standard Properties Ltd').slice(1, 6), [500, 0, 700, -200, 'They owe us £200.00']);
    assert.ok(!wb.worksheets.some((s) => s.name === 'Profit and Loss'));
  }
  const none = await buildCompanyLoans('best-standard', period);
  assert.equal((await allLedgersPdf(none)).subarray(0, 5).toString(), '%PDF-');
  assert.ok((await allLedgersExcel(none)).length > 0);
});

test('ALL LEDGER: a loan is not listed as a transfer between own accounts', async () => {
  const other = (await buildAllLedgers('old-street', period)).groups.find((g) => g.key === 'other');
  const transfers = other.ledgers.find((l) => l.name === 'Transfers between own accounts');
  assert.equal(transfers.count, 1);
  assert.deepEqual(figures(transfers).slice(1, 3), [40, 40]);
  const loans = other.ledgers.find((l) => l.name === 'Loan - Intra Company Loan');
  assert.deepEqual(figures(loans).slice(1, 3), [87, 735]);
});
