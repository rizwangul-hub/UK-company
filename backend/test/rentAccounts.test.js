import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { generateExcelReport, generatePdfReport } from '../src/services/reportExportService.js';
import { composeRentAccounts, findLeaseForReceipt, runRentAccounts } from '../src/services/rentAccountService.js';

const building = { _id: 'p', name: '127 Southend Road' };
const shop = { _id: 'shop', unitName: 'Shop' };
const flat = { _id: 'flat', unitName: 'Flat' };
const lease = (extra) => ({ _id: 'l1', tenantId: 't1', propertyId: building, unitId: shop, startDate: '2024-01-04', status: 'ACTIVE', rentAmount: 1666.67, rentDueDay: 8, ...extra });
const receipt = (transactionDate, amount, unitId = shop) => ({ _id: `${transactionDate}-${amount}`, transactionDate, amount, propertyId: building, unitId, voucherNo: 'V' });
const run = (leases, transactions, extra = {}) => composeRentAccounts({
  leases, transactions, schedules: [], payments: [], unitCounts: new Map([['p', 2]]), now: new Date('2026-12-24'), ...extra,
});

test('RENT ACCOUNT: bank rent reproduces the Holdings statement of account to the penny', () => {
  const paid = [['2025-12-31', 1660], ['2026-01-05', 200], ['2026-01-12', 200], ['2026-01-19', 200], ['2026-01-27', 1660], ['2026-02-16', 200],
    ['2026-02-24', 1500], ['2026-03-05', 160], ['2026-03-16', 1000], ['2026-04-07', 660], ['2026-04-29', 1660], ['2026-06-01', 1200.01], ['2026-06-12', 460],
    ['2026-07-01', 1000], ['2026-09-01', 2000], ['2026-10-01', 1000], ['2026-11-02', 1000], ['2026-11-16', 1705.89], ['2026-11-23', 300],
    ['2026-11-30', 700], ['2026-12-01', 348.43], ['2026-12-14', 1000]];
  const { accounts } = run([lease({ accountStartDate: '2025-12-24', openingBalance: 3599.17 })], paid.map(([d, a]) => receipt(d, a)));
  const ledger = runRentAccounts(accounts);
  assert.equal(ledger.openingBalance, 3599.17);
  assert.equal(ledger.totalCharged, 20000.04);
  assert.equal(ledger.totalReceived, 19814.33);
  assert.equal(ledger.closingBalance, 3784.88);
  const autumn = runRentAccounts(accounts, { periodStart: new Date('2026-09-01'), periodEnd: new Date('2026-09-30') });
  assert.deepEqual([autumn.openingBalance, autumn.closingBalance], [5172.52, 4839.19]);
});

test('RENT ACCOUNT: rent goes only to the lease of its own unit; anything else is reported, not guessed', () => {
  const { accounts, unlinked } = run([lease()], [receipt('2026-11-02', 1000), receipt('2026-11-10', 1150, flat), receipt('2026-11-11', 10, null)]);
  assert.equal(runRentAccounts(accounts).totalReceived, 1000);
  assert.deepEqual(unlinked.map((t) => t.amount), [1150, 10]);
  const before = lease({ _id: 'a', endDate: '2026-05-31', status: 'EXPIRED' });
  const after = lease({ _id: 'b', startDate: '2026-06-01' });
  assert.equal(findLeaseForReceipt(receipt('2026-05-01', 1), [before, after], 2)._id, 'a');
  assert.equal(findLeaseForReceipt(receipt('2026-07-01', 1), [before, after], 2)._id, 'b');
});

test('RENT ACCOUNT: agent commission explains the gap between the rent and the bank receipt', () => {
  const { accounts } = run([lease({ unitId: flat, rentAmount: 1200, rentDueDay: 1, agentCommission: 50 })],
    [receipt('2026-11-10', 1150, flat), receipt('2026-12-10', 800, flat)]);
  const ledger = runRentAccounts(accounts);
  assert.deepEqual([ledger.totalCharged, ledger.totalReceived, ledger.totalCommission, ledger.closingBalance], [2400, 2050, 100, 350]);
});

test('RENT ACCOUNT: months already billed and receipts already recorded are not counted twice', () => {
  const tx = receipt('2026-12-02', 1666.67);
  const { accounts, unlinked } = run([lease()], [tx], {
    schedules: [{ tenantId: 't1', agreementId: 'l1', propertyId: building, unitId: shop, billingMonth: '2026-12', dueDate: '2026-12-01', expectedAmount: 1666.67 }],
    payments: [{ _id: 'pay1', tenantId: 't1', agreementId: 'l1', propertyId: building, unitId: shop, transactionId: tx._id, billingMonth: '2026-12', paymentDate: '2026-12-02', amount: 1666.67 }],
  });
  const ledger = runRentAccounts(accounts);
  assert.deepEqual([ledger.entries.length, ledger.closingBalance, unlinked.length], [2, 0, 0]);
});

test('RENT ACCOUNT: a new lease on the unit stops the rent of the old one', () => {
  const { accounts } = run([lease({ _id: 'a', rentDueDay: 1, accountStartDate: '2026-09-01' }), lease({ _id: 'b', tenantId: 't2', rentDueDay: 1, startDate: '2026-11-01', accountStartDate: '2026-11-01' })], []);
  assert.deepEqual(accounts.map((a) => a.rows.map((r) => r.billingMonth)), [['2026-09', '2026-10'], ['2026-11', '2026-12']]);
});

test('RENT ACCOUNT: a lease entered twice is billed once', () => {
  const schedule = (agreementId, billingMonth) => ({ tenantId: 't1', agreementId, propertyId: building, unitId: shop, billingMonth, dueDate: `${billingMonth}-01`, expectedAmount: 1650 });
  const twice = [lease({ _id: 'a', rentAmount: 1650, rentDueDay: 1 }), lease({ _id: 'b', rentAmount: 1650, rentDueDay: 1 })];
  const { accounts } = run(twice, [receipt('2026-10-05', 1600)], { schedules: [schedule('a', '2026-12'), schedule('b', '2026-12'), schedule('b', '2026-11')] });
  assert.equal(accounts.length, 1);
  assert.deepEqual(accounts[0].rows.map((r) => [r.billingMonth, r.charged]), [['2026-10', 1650], ['2026-10', 0], ['2026-11', 1650], ['2026-12', 1650]]);
});

test('STATEMENT: rent periods run from the lease start day and payments read "Payment"', () => {
  const { accounts } = run([lease({ startDate: '2024-01-04', rentAmount: 1666.67, rentDueDay: 8, accountStartDate: '2026-02-01', openingBalance: 1345.84 })], [receipt('2026-02-16', 200)]);
  assert.deepEqual(accounts[0].rows.slice(0, 2).map((r) => r.description), ['Rent for 04/02/2026 - 03/03/2026', 'Payment']);
});

test('STATEMENT: one tenant gets the statement layout, with balances that follow the rows', async () => {
  const row = (date, moneyOut, moneyIn, runningBalance, description) => ({ date, voucherNo: 'X-1', description, moneyOut, moneyIn, runningBalance });
  const report = {
    companyId: 'old-street', companyLegalName: 'Old Street Holdings Ltd',
    statement: { tenantName: 'PENNS INC.LTD', tenantAddress: '', properties: ['127 Southend Road'], from: '2026-02-01', to: '2026-12-24', commission: 0 },
    summary: { openingBalance: 1345.84, totalMoneyOut: 1666.67, totalMoneyIn: 200, closingBalance: 2812.51 },
    entries: [row('2026-02-08', 1666.67, 0, 3012.51, 'Rent for 04/02/2026 - 03/03/2026'), row('2026-02-16', 0, 200, 2812.51, 'Payment')],
  };
  assert.equal((await generatePdfReport(report)).subarray(0, 4).toString(), '%PDF');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await generateExcelReport(report));
  const sheet = book.getWorksheet('Statement of Account');
  const rows = [];
  sheet.eachRow((r) => rows.push([1, 2, 3, 4, 5, 6, 7].map((c) => r.getCell(c).result ?? r.getCell(c).value)));
  const start = rows.findIndex((r) => r[2] === 'Starting Balance');
  assert.deepEqual(rows[start - 1], ['Date', 'Reference', 'Description', 'Payee', 'Debit', 'Credit', 'Balance']);
  assert.deepEqual(rows.slice(start, start + 3).map((r) => r[6]), [-1345.84, -3012.51, -2812.51]);
  assert.ok(rows.some((r) => String(r[0]).startsWith('Total Outstanding') && r[3] === 2812.51));
});

test('STATEMENT: a missing lease is never shown as tenant credit', async () => {
  const report = (leaseMissing) => ({
    companyId: 'old-street', companyLegalName: 'Old Street Holdings Ltd',
    statement: { tenantName: 'A', tenantAddress: '', properties: ['P'], from: '2026-02-01', to: '2026-12-24', commission: 0, leaseMissing },
    summary: { openingBalance: 0, totalMoneyOut: 0, totalMoneyIn: 200, closingBalance: -200 },
    entries: [{ date: '2026-02-16', voucherNo: 'X', description: 'Payment', moneyOut: 0, moneyIn: 200, runningBalance: -200 }],
  });
  const labels = async (leaseMissing) => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await generateExcelReport(report(leaseMissing)));
    const found = [];
    book.worksheets[0].eachRow((r) => found.push(String(r.getCell(1).value)));
    return found.join('\n');
  };
  assert.match(await labels(false), /Tenant in Credit/);
  assert.match(await labels(true), /Not Final \(Lease Missing\)/);
  assert.doesNotMatch(await labels(true), /Tenant in Credit/);
  assert.equal((await generatePdfReport(report(true))).subarray(0, 4).toString(), '%PDF');
});

test('STATEMENT: a property ledger has no Payee column, a tenant statement keeps it', async () => {
  const report = (hidePayee) => ({
    companyId: 'old-street', companyLegalName: 'Old Street Holdings Ltd',
    statement: { tenantName: 'A', tenantAddress: '', properties: ['P'], from: '2026-02-01', to: '2026-12-24', commission: 0, hidePayee },
    summary: { openingBalance: 100, totalMoneyOut: 500, totalMoneyIn: 200, closingBalance: 400 },
    entries: [
      { date: '2026-02-08', voucherNo: 'I', description: 'Rent', payee: 'SOMEONE', moneyOut: 500, moneyIn: 0, runningBalance: 600 },
      { date: '2026-02-16', voucherNo: 'X', description: 'Payment', payee: 'SOMEONE', moneyOut: 0, moneyIn: 200, runningBalance: 400 },
    ],
  });
  for (const hidePayee of [true, false]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await generateExcelReport(report(hidePayee)));
    const sheet = book.worksheets[0];
    const rows = [];
    sheet.eachRow((row) => rows.push(row.values.slice(1)));
    const at = rows.findIndex((row) => row[0] === 'Date');
    assert.deepEqual(rows[at], ['Date', 'Reference', 'Description', ...(hidePayee ? [] : ['Payee']), 'Debit', 'Credit', 'Balance']);
    assert.equal(JSON.stringify(rows).includes('SOMEONE'), !hidePayee);
    assert.equal(rows[at + 3].at(-1).result, -400);
    const [b, d, c] = hidePayee ? ['F', 'D', 'E'] : ['G', 'E', 'F'];
    assert.match(rows[at + 3].at(-1).formula, new RegExp(`^${b}\\d+-${d}\\d+\\+${c}\\d+$`));
    assert.equal((await generatePdfReport(report(hidePayee))).subarray(0, 4).toString(), '%PDF');
  }
});
