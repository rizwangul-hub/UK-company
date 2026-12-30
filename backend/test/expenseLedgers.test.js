import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { buildExpenseLedgers, composeExpenseLedgers, expenseLedgersExcel, expenseLedgersPdf, tabNames } from '../src/services/expenseLedgerService.js';

const entry = (n, amount, extra = {}) => ({ _id: `t${n}`, date: `2026-03-0${n}`, voucherNo: `V-${n}`, narration: '=Work', propertyName: 'Sample House', accountName: 'Main Account', amount, pnlAmount: amount, ...extra });
const pnl = {
  summary: { operatingExpenses: 350, financeCosts: 80, totalExpenses: 430, unclassifiedCount: 1, unclassifiedTotal: 5 },
  breakdown: {
    operatingExpenses: [
      { category: 'Repairs', total: 300, count: 2, transactions: [entry(1, 100), entry(2, 200)] },
      { category: 'Insurance', total: 50, count: 1, transactions: [entry(3, 50)] },
    ],
    // A mortgage payment of 500 of which only 80 is interest.
    financeCosts: [{ category: '13/15 Sample Road,', total: 80, count: 1, transactions: [entry(4, 500, { pnlAmount: 80 })] }],
  },
};
const report = composeExpenseLedgers(pnl, { companyId: 'old-street', from: '2026-01-01', to: '2026-12-31' });

test('EXPENSES: one ledger each, with a running total that ends on the profit and loss figure', () => {
  assert.deepEqual(report.ledgers.map((l) => [l.name, l.rows.at(-1).running, l.total]), [['Repairs', 300, 300], ['Insurance', 50, 50], ['Interest: 13/15 Sample Road,', 80, 80]]);
  assert.equal(report.ledgers.reduce((sum, l) => sum + l.total, 0), report.total);
});

test('EXCEL: a summary that links to a separate tab for every expense', async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await expenseLedgersExcel(report));
  assert.deepEqual(wb.worksheets.map((s) => s.name), ['Summary', 'Repairs', 'Insurance', 'Interest - 13-15 Sample Road']);
  const summary = wb.getWorksheet('Summary');
  assert.deepEqual(summary.getCell('A6').value, { formula: `HYPERLINK("#'Repairs'!A1","Repairs")`, result: 'Repairs' });
  assert.deepEqual([6, 7, 8, 9, 10, 11].map((row) => summary.getCell(row, 4).value.result), [300, 50, 350, 80, 80, 430]);
  const repairs = wb.getWorksheet('Repairs');
  assert.equal(repairs.getCell('C6').value, "'=Work");
  assert.equal(repairs.getCell('F8').value.result, 300);
  assert.equal(summary.getCell('D6').value.formula, "'Repairs'!F8");
});

test('EXCEL: tab names are allowed by Excel and never the same', () => {
  const names = tabNames(['Summary', 'A/B: C?', 'x'.repeat(40), 'x'.repeat(41), "Tenant's"]);
  assert.deepEqual(names.slice(0, 2), ['Summary 2', 'A-B - C']);
  assert.ok(names.every((name) => name.length <= 31 && !/[\\/*?:[\]']/.test(name)));
  assert.equal(new Set(names).size, names.length);
});

test('PDF: opens, also when there are no expenses', async () => {
  const empty = composeExpenseLedgers({ summary: { ...pnl.summary, operatingExpenses: 0, financeCosts: 0, totalExpenses: 0 }, breakdown: { operatingExpenses: [], financeCosts: [] } }, { companyId: 'old-street', from: '2026-01-01', to: '2026-01-02' });
  for (const one of [report, empty]) assert.equal((await expenseLedgersPdf(one)).subarray(0, 5).toString(), '%PDF-');
  assert.ok((await expenseLedgersExcel(empty)).length > 0);
});

test('DATES: wrong dates are refused before anything is read', async () => {
  await assert.rejects(buildExpenseLedgers('old-street', { from: '2026-02-30', to: '2026-03-01' }), /valid From date/);
  await assert.rejects(buildExpenseLedgers('old-street', { from: '2026-03-02', to: '2026-03-01' }), /must not be before/);
});
