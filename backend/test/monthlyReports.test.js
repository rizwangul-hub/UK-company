import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { composeMonthlyReport, hasMissedMonth, hideColumns, linesFor, noteOf, resolveMonths } from '../src/services/monthlyReportService.js';
import { monthlyReportExcel, monthlyReportPdf } from '../src/services/monthlyReportExport.js';

let serial = 0;
const tx = (date, amount, head, subHead, extra = {}) => ({
  _id: `t${++serial}`, transactionDate: date, amount: Math.abs(amount), direction: amount > 0 ? 'IN' : 'OUT', accountId: 'bank',
  transactionType: amount > 0 ? 'INCOME' : 'EXPENSE', head, subHead, narration: '', ...extra,
});
const compose = (transactions, extra = {}) => composeMonthlyReport({
  companyId: 'old-street', companyName: 'Old Street Holdings Ltd', months: ['2026-02', '2026-03'], transactions,
  accounts: [{ _id: 'bank', openingBalance: 100, currentBalance: 0 }], now: new Date('2026-06-01'), ...extra,
});
const rowOf = (report, id, label) => report.tables.find((t) => t.id === id).rows.find((r) => r.cells[0] === label)?.cells;
const isBalanced = (report) => report.checks.slice(0, 3).every((check) => check.value === 0);

test('MONTHS: the default is the 12-month year that contains today', () => {
  const now = new Date('2026-12-24');
  assert.deepEqual([resolveMonths({ firstMonth: '2026-02', now })[0], resolveMonths({ firstMonth: '2026-02', now }).at(-1)], ['2026-02', '2027-01']);
  assert.equal(resolveMonths({ firstMonth: '2024-02', now })[0], '2026-02');
  assert.equal(resolveMonths({ now }).length, 12);
  assert.throws(() => resolveMonths({ from: '2026-13' }), /Months must look like/);
  assert.throws(() => resolveMonths({ from: '2026-05', to: '2026-04' }), /must not be before/);
  assert.throws(() => resolveMonths({ from: '2025-01', to: '2026-04' }), /12 months or fewer/);
});

test('LINES: every kind of entry has one place', () => {
  const place = (entry) => linesFor(entry).map((l) => `${l.section}:${l.line}:${l.cash}`);
  assert.deepEqual(place(tx('2026-02-01', 500, 'Income', 'Rent', { narration: 'MR SLOAN loan st' })), ['income:Rental income:500']);
  assert.deepEqual(place(tx('2026-02-01', 9, 'Income', 'Council Refund')), ['income:Refunds received:9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Admin Expenses', 'Rent Deposit Insurance')), ['expense:Insurance:-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Admin Expenses', 'Corporation Tax')), ['tax:Corporation tax:-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Mortgage', 'Interest Expenses')), ['finance:Mortgage interest:-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Loan', 'Intra Company Loan', { narration: 'Global Standard Properties Ltd' })), ['liability:Global Standard Properties Ltd:-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Transfer', 'Property Purchase')), ['asset:Property purchases:-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, '', '')), ['liability:Not categorised yet (please review):-9']);
  assert.deepEqual(place(tx('2026-02-01', -9, 'Transfer', '', { counterAccountId: 'cash' })), []);
});

test('REPORT: profit, balance sheet and bank agree, with earlier entries in the opening balance', () => {
  const report = compose([
    tx('2026-01-10', 1000, 'Income', 'Rent'),
    tx('2026-01-11', -300, 'Loan', 'Funding Circle'),
    tx('2026-02-10', 1200, 'Income', 'Rent'),
    tx('2026-02-12', -200, 'Admin Expenses', 'Repair and Maintainance'),
    tx('2026-03-12', 50, 'Admin Expenses', 'Repair and Maintainance'),
    tx('2026-03-13', -400, 'Interest Expenses', '104 Pretoria Road'),
    tx('2026-03-14', -100, 'Admin Expenses', 'Corporation Tax'),
    tx('2026-03-15', 700, 'Loan', 'Funding Circle'),
    tx('2026-04-01', 9999, 'Income', 'Rent'),
  ]);
  assert.ok(isBalanced(report));
  assert.deepEqual(rowOf(report, 'profit-and-loss', 'Property repairs & maintenance'), ['Property repairs & maintenance', 200, -50, 150]);
  assert.deepEqual(rowOf(report, 'profit-and-loss', 'PROFIT AFTER TAX'), ['PROFIT AFTER TAX', 1000, -450, 550]);
  assert.deepEqual(rowOf(report, 'balance-sheet', 'Cash at bank and in hand').slice(1, 4), [800, 1250, 2050]);
  assert.deepEqual(rowOf(report, 'balance-sheet', 'Funding Circle').slice(1, 4), [-300, 700, 400]);
  assert.deepEqual(rowOf(report, 'balance-sheet', 'Opening capital and reserves').slice(1, 4), [1100, 0, 1100]);
  assert.deepEqual(rowOf(report, 'interest-payments', '104 Pretoria Road').slice(2, 5), [0, 400, 400]);
});

test('REPORT: a mortgage payment is split, and moving money between own accounts is not profit', () => {
  const payment = tx('2026-02-10', -1000, 'Interest Expenses', '', { transactionType: 'MORTGAGE_PAYMENT' });
  const report = compose(
    [payment, tx('2026-02-11', -500, 'Transfer', '', { transactionType: 'TRANSFER', counterAccountId: 'cash' })],
    { accounts: [{ _id: 'bank', openingBalance: 5000 }, { _id: 'cash', openingBalance: 0 }], mortgagePayments: [{ transactionId: payment._id, interestAmount: 600, principalAmount: 380, feeAmount: 20 }] }
  );
  assert.ok(isBalanced(report));
  assert.equal(report.totals.interest, 600);
  assert.equal(report.totals.expenses, 20);
  assert.equal(report.totals.cash, 4000);
  assert.deepEqual(rowOf(report, 'balance-sheet', 'Mortgage loans').slice(1, 4), [0, -380, -380]);
});

test('RENT: units use their lease, and rent with no unit or property still counts', () => {
  const place = { properties: [{ _id: 'p', name: '127 Southend Road' }], units: [{ _id: 'u1', propertyId: 'p', unitName: 'Shop', targetRent: 900 }, { _id: 'u2', propertyId: 'p', unitName: 'Flat', targetRent: 1200 }] };
  const report = compose([
    tx('2026-02-10', 1000, 'Income', 'Rent', { propertyId: 'p', unitId: 'u1' }),
    tx('2026-02-11', 70, 'Income', 'Rent', { propertyId: 'p' }),
    tx('2026-02-12', 30, 'Income', 'Rent'),
  ], { ...place, leases: [{ propertyId: 'p', unitId: 'u1', startDate: '2024-01-04', status: 'ACTIVE', rentAmount: 1666.67, agentCommission: 50, rentDueDay: 8 }] });
  const rows = report.tables.find((t) => t.id === 'rent-receipts').rows.map((r) => r.cells);
  assert.deepEqual(rows.find((r) => r[1] === 'Shop'), ['127 Southend Road', 'Shop', 1666.67, -50, 1616.67, 8, 1000, 0, 1000]);
  assert.deepEqual(rows.find((r) => r[1] === 'Flat').slice(2, 6), [1200, 0, 1200, '']);
  assert.equal(rows.find((r) => r[1] === 'No unit chosen').at(-1), 70);
  assert.equal(rows.find((r) => r[0] === 'Not linked to a property').at(-1), 30);
  assert.equal(rows.at(-1).at(-1), 1100);
  assert.ok(isBalanced(report));
});

test('FILES: Excel and PDF open, also for a company with no entries', async () => {
  for (const report of [compose([]), compose([tx('2026-02-10', 1200, 'Income', 'Rent')])]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await monthlyReportExcel(report));
    assert.equal(book.worksheets.length, report.tables.length);
    const profit = book.getWorksheet('Profit and Loss');
    const last = profit.getRow(profit.rowCount);
    assert.equal(last.getCell(1).value, 'PROFIT AFTER TAX');
    assert.equal(last.getCell(4).value.result ?? 0, report.totals.profitAfterTax);
    assert.equal((await monthlyReportPdf(report)).subarray(0, 4).toString(), '%PDF');
  }
});

test('SUMMARY: outstanding rent is shown per property, and blank where there is no lease', () => {
  const report = compose([tx('2026-02-10', 800, 'Income', 'Rent', { propertyId: 'a' })], {
    properties: [{ _id: 'a', name: 'A Road' }, { _id: 'b', name: 'B Road', contractualRent: 500 }],
    leases: [{ propertyId: 'a', startDate: '2024-01-01', status: 'ACTIVE', rentAmount: 1000, agentCommission: 50 }], rentOwed: new Map([['a', { amount: 200, missed: false }]]),
  });
  assert.deepEqual(report.tables[0].columns.filter((column) => !column.extra).map((column) => column.label),
    ['Property', 'Gross rent (pm)', 'Agent fee', 'Net rent (pm)', 'Rent received', 'Total outstanding']);
  assert.deepEqual(rowOf(report, 'summary', 'A Road').slice(1), [1000, -50, 950, 800, 200, 12000, 11400, 0, 800]);
  assert.deepEqual(rowOf(report, 'summary', 'B Road').slice(1, 6), [500, 0, 500, 0, '']);
  assert.deepEqual(rowOf(report, 'summary', 'TOTAL').slice(1, 6), [1500, -50, 1450, 800, 200]);
  assert.match(noteOf(report.tables[0]), /31\/03\/2026.*no lease is entered: B Road\./);
});

test('SUMMARY: hidden columns are left out of the files and the other figures stay right', async () => {
  const report = compose([tx('2026-02-10', 800, 'Income', 'Rent', { propertyId: 'a' }), tx('2026-02-11', -300, 'Interest Expenses', '', { propertyId: 'a' })], { properties: [{ _id: 'a', name: 'A Road' }] });
  const summary = async (keys) => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await monthlyReportExcel(hideColumns(report, keys)));
    const sheet = book.getWorksheet('Summary');
    return [5, 6, 7].map((r) => sheet.getRow(r).values.slice(1).map((v) => v?.formula ?? v));
  };
  assert.deepEqual(await summary(['grossMonth', 'agentFee', 'netMonth', 'grossYear', 'netYear', 'outstanding']), [
    ['Property', 'Rent received', 'Interest paid', 'Rent less interest'], ['A Road', 800, 300, 'B6-C6'], ['TOTAL', 'SUM(B6:B6)', 'SUM(C6:C6)', 'SUM(D6:D6)'],
  ]);
  assert.deepEqual((await summary(['grossMonth', 'agentFee', 'netMonth', 'grossYear', 'netYear', 'interest', 'outstanding']))[1], ['A Road', 800, 500]);
  const all = report.tables[0].columns.map((column) => column.key).filter(Boolean);
  assert.equal((await monthlyReportPdf(hideColumns(report, all))).subarray(0, 4).toString(), '%PDF');
  assert.doesNotMatch(noteOf(hideColumns(report, all).tables[0]), /outstanding/);
  assert.equal(hideColumns(report, ['']).tables[0], report.tables[0]);
});

test('SUMMARY: rows are red for a month with no rent, green for part paid, and plain when nothing is owed', async () => {
  const at = new Date('2026-03-31T23:59:59Z');
  const row = (type, month, charged, received) => ({ transactionType: type, billingMonth: month, date: `${month}-05`, charged, received });
  const account = (march) => ({ openingBalance: 0, rows: [
    row('RENT_DUE', '2026-02', 100, 0), row('RENT_PAID', '2026-02', 0, 100),
    row('RENT_DUE', '2026-03', 100, 0), row('AGENT_COMMISSION', '2026-03', 0, 5), ...(march ? [row('RENT_PAID', '2026-03', 0, march)] : []),
  ] });
  assert.equal(hasMissedMonth(account(0), at), true);
  assert.equal(hasMissedMonth(account(50), at), false);
  assert.equal(hasMissedMonth(account(95), at), false);
  assert.equal(hasMissedMonth(account(0), new Date('2026-02-28T23:59:59Z')), false);

  const names = ['None', 'Part', 'Full', 'Credit'];
  const report = compose([], {
    properties: names.map((name) => ({ _id: name, name })),
    rentOwed: new Map([['None', { amount: 95, missed: true }], ['Part', { amount: 45, missed: false }], ['Full', { amount: 0, missed: false }], ['Credit', { amount: -20, missed: true }]]),
  });
  const fills = Object.fromEntries(report.tables[0].rows.map((r) => [r.cells[0], r.fill]));
  assert.deepEqual(fills, { None: 'red', Part: 'green', Full: undefined, Credit: undefined, TOTAL: undefined });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await monthlyReportExcel(hideColumns(report, ['grossYear'])));
  const colour = (name) => { let found; book.getWorksheet('Summary').eachRow((r) => { if (r.getCell(1).value === name) found = r.getCell(3).fill.fgColor.argb; }); return found; };
  assert.equal(colour('None'), 'FFF9CDD3');
  assert.equal(colour('Part'), 'FFC3E9CF');
  assert.notEqual(colour('Full'), 'FFC3E9CF');
});
