import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { connectTestDatabase } from './helpers/testDatabase.js';
import Account from '../src/models/Account.js';
import Category from '../src/models/Category.js';
import StatementImportBatch from '../src/models/StatementImportBatch.js';
import StatementImportRow from '../src/models/StatementImportRow.js';
import Transaction from '../src/models/Transaction.js';
import { detectCardColumns } from '../src/services/cardStatement.js';
import { postLedgerTransaction } from '../src/services/ledgerService.js';
import { calculateProfitAndLoss } from '../src/services/profitLossService.js';
import {
  getReconciliationReport, parseStatementBuffer, postBatchTransactions, reverseBatchTransactions, saveStatementBatch,
} from '../src/services/statementImportService.js';

const companyId = 'old-street';
const at = {};
const csv = (...lines) => Buffer.from(lines.join('\n'));
const read = (buffer, name = 'card.csv', mapping = {}) => parseStatementBuffer(buffer, name, mapping, { card: true });
const brief = (parsed) => parsed.parsedRows.map((r) => `${r.direction} ${r.amount} ${r.description}`);
const balanceOf = async (id) => Math.round((await Account.findById(id).lean()).currentBalance * 100) / 100;
const upload = async (accountId, buffer, filename = 'card.csv') => {
  const { batch } = await saveStatementBatch({ companyId, accountId, filename, fileBuffer: buffer });
  return { batch, rows: await StatementImportRow.find({ batchId: batch._id }).sort({ rowIndex: 1 }).lean() };
};
const filed = (r) => [r.head, r.subHead].filter(Boolean).join(' > ');
const post = (data) => postLedgerTransaction({ companyId, ...data });

before(async () => {
  await connectTestDatabase();
  await Promise.all([Account, Category, Transaction, StatementImportBatch, StatementImportRow].map((m) => m.deleteMany({ companyId })));
  const head = async (name, type, subs) => {
    const main = await Category.create({ companyId, name, type, isMainHead: true });
    for (const sub of subs) at[sub] = await Category.create({ companyId, name: sub, type, parentCategoryId: main._id });
    at[name] = main;
  };
  await head('Admin Expenses', 'OPERATING_EXPENSE', ['Bank Charges', 'Repair and Maintainance', 'Subscriptions']);
  await head('Loan', 'TRANSFER', ['Capital on Tap', 'Director Loan']);
  const open = async (name, accountType, balance) => (await Account.create({ companyId, name, accountType, openingBalance: balance, currentBalance: balance }))._id;
  at.bank = await open('Main Account', 'BANK', 20000);
  at.card = await open('Capital on Tap', 'CARD', 0);
  const on = (accountId, day, direction, amount, narration, headName, subName) =>
    post({ transactionDate: `2026-0${day}`, transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE', accountId, amount, direction, narration, headId: at[headName]?._id, subHeadId: at[subName]?._id, categoryId: at[subName]?._id });
  await on(at.card, '1-31', 'OUT', 1000, 'Capital on Tap card balance owed at 31/01/2026', 'Loan', 'Capital on Tap');
  await on(at.card, '3-05', 'OUT', 120.5, 'SAMPLE TOOLS LTD - ROMFORD', 'Admin Expenses', 'Repair and Maintainance');
  await on(at.card, '3-06', 'OUT', 50, 'SAMPLE PARKING - LONDON', 'Admin Expenses', 'Subscriptions');
  await on(at.bank, '3-20', 'OUT', 400, 'Capital on Tab', 'Loan', 'Capital on Tap');
});
after(() => mongoose.disconnect());

test('CARD FILE: spending is OUT and payments are IN, whichever sign the file uses', async () => {
  const want = ['OUT 25.5 Tool Shop', 'IN 500 Payment received', 'OUT 1200 Plumber', 'IN 10 Refund - Tool Shop'];
  const plus = await read(csv('Date,Merchant,Amount', '01/03/2026,Tool Shop,25.50', '02/03/2026,Payment received,-500.00', '03/03/2026,Plumber,"£1,200.00"', '04/03/2026,Refund - Tool Shop,-10'));
  assert.deepEqual(brief(plus), want);
  assert.equal(plus.detectedMapping.spending, 'plus');
  const minusFile = csv('Date,Merchant,Amount', '01/03/2026,Tool Shop,-25.50', '02/03/2026,Payment received,500.00', '03/03/2026,Plumber,"-£1,200.00"', '04/03/2026,Refund - Tool Shop,10');
  const minus = await read(minusFile);
  assert.deepEqual(brief(minus), want);
  assert.equal(minus.detectedMapping.spending, 'minus');
  // The person can turn it round, and that choice comes back with the mapping.
  const turned = await read(minusFile, 'card.csv', { ...minus.detectedMapping, spending: 'plus' });
  assert.equal(turned.parsedRows[0].direction, 'IN');
});

test('CARD FILE: figures without a sign are read by their words, and declined lines are left out', async () => {
  const parsed = await read(csv('Transaction Date,Posted Date,Description,Type,Status,Amount (GBP)',
    '01/03/2026,03/03/2026,Tool Shop,Purchase,Settled,25.50', '02/03/2026,02/03/2026,Bank transfer,Payment,Settled,500', '03/03/2026,,Fuel,Purchase,Declined,80'));
  assert.deepEqual(brief(parsed), ['OUT 25.5 Tool Shop', 'IN 500 Bank transfer']);
  assert.equal(parsed.notChargedRows, 1);
  assert.equal(parsed.bothSigns, false);
  assert.equal(parsed.parsedRows[0].transactionDate.toISOString().slice(0, 10), '2026-03-01');
});

test('CARD FILE: two money columns, Excel, and a balance that is owed', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Card');
  sheet.addRows([['Date', 'Merchant', 'Debit', 'Credit', 'Balance'], [new Date('2026-03-03'), 'Tool Shop', 30, null, 130], [new Date('2026-03-02'), 'Payment', null, 50, 100], [new Date('2026-03-01'), 'Fuel', 20, null, 150]]);
  const parsed = await read(Buffer.from(await book.xlsx.writeBuffer()), 'card.xlsx');
  assert.deepEqual(brief(parsed), ['OUT 30 Tool Shop', 'IN 50 Payment', 'OUT 20 Fuel']);
  assert.deepEqual([parsed.openingBalance, parsed.closingBalance], [-130, -130]);
  const map = detectCardColumns(['Card number', 'Merchant address', 'Cardholder', 'Payments', 'Spent', 'Available credit', 'Date']);
  assert.deepEqual([map.creditCol, map.debitCol, map.dateCol, map.descCol], [3, 4, 6, -1]);
  await assert.rejects(read(Buffer.from('not excel'), 'card.xls'), /save it as/);
});

test('CARD FILE: a bank statement is still read the bank way', async () => {
  const parsed = await parseStatementBuffer(csv('Date,Description,Amount', '01/03/2026,Shop,-5', '02/03/2026,Rent,500'), 'bank.csv');
  assert.deepEqual(parsed.parsedRows.map((r) => r.direction), ['OUT', 'IN']);
});

test('CARD FILE: lines already entered by hand are found, and the rest get their heads', async () => {
  const { batch, rows } = await upload(at.card, csv('Date,Merchant,Amount',
    '20/01/2026,Old Shop,15.00',
    '07/03/2026,SAMPLE TOOLS LTD - ROMFORD,120.50', // entered by hand on 05/03
    '06/03/2026,SAMPLE PARKING - LONDON,50.00', // entered by hand
    '06/03/2026,SAMPLE PARKING - LONDON,50.00', // a second, real one
    '10/03/2026,SAMPLE TOOLS LTD - ROMFORD,75.25',
    '21/03/2026,Payment received,-400.00',
    '28/03/2026,Payment received,-300.00',
    '30/03/2026,Interest charge,22.10',
    '31/03/2026,SAMPLE TOOLS LTD - ROMFORD,-20.00',
    '31/03/2026,Never Seen,9.99'));
  at.batch = batch;
  const [old, tools, park1, park2, tools2, paid, unpaid, interest, refund, unknown] = rows;
  assert.deepEqual([old.status, old.isExcluded], ['SKIPPED', true]);
  assert.match(old.classificationReason, /opening balance/);
  assert.equal(tools.isDuplicate, true);
  assert.equal([park1, park2].filter((r) => r.isDuplicate).length, 1);
  assert.deepEqual([filed(tools2), tools2.direction], ['Admin Expenses > Repair and Maintainance', 'OUT']);
  assert.deepEqual([filed(paid), paid.direction, paid.status], ['Loan > Capital on Tap', 'IN', 'APPROVED']);
  assert.match(paid.classificationReason, /in the bank$/);
  assert.deepEqual([filed(unpaid), unpaid.status], ['Loan > Capital on Tap', 'NEEDS_REVIEW']);
  assert.deepEqual([filed(interest), interest.suggestedType, interest.status], ['Admin Expenses > Bank Charges', 'EXPENSE', 'APPROVED']);
  assert.deepEqual([filed(refund), refund.direction, refund.status], ['Admin Expenses > Repair and Maintainance', 'IN', 'NEEDS_REVIEW']);
  assert.deepEqual([filed(unknown), unknown.status], ['', 'NEEDS_REVIEW']);
});

test('CARD FILE: posting changes only the card, a second upload adds nothing, and it can be undone', async () => {
  const before1 = [await balanceOf(at.bank), await balanceOf(at.card)];
  assert.deepEqual(before1, [19600, -1170.5]);
  const done = await postBatchTransactions({ batchId: at.batch._id });
  assert.deepEqual([done.postedCount, done.failedCount], [7, 0]);
  // 50 + 75.25 + 22.10 + 9.99 spent, 400 + 300 + 20 paid back.
  assert.deepEqual([await balanceOf(at.bank), await balanceOf(at.card)], [19600, -607.84]);
  const again = await upload(at.card, csv('Date,Merchant,Amount', '10/03/2026,SAMPLE TOOLS LTD - ROMFORD,75.25', '21/03/2026,Payment received,-400.00', '30/03/2026,Interest charge,22.10'));
  assert.ok(again.rows.every((r) => r.isDuplicate));
  assert.equal((await postBatchTransactions({ batchId: again.batch._id })).postedCount, 0);
  const check = await getReconciliationReport(companyId, at.card);
  assert.equal(check.ledgerCalculatedBalance, -607.84);
  await reverseBatchTransactions({ batchId: at.batch._id, companyId });
  assert.deepEqual([await balanceOf(at.bank), await balanceOf(at.card)], before1);
});

test('CARD FILE: a bill entered as a transfer is not entered again from either statement', async () => {
  await post({ transactionDate: '2026-04-10', transactionType: 'TRANSFER', accountId: at.bank, counterAccountId: at.card, amount: 250, direction: 'OUT', narration: 'Card bill' });
  const fromCard = (await upload(at.card, csv('Date,Merchant,Amount', '12/04/2026,Payment received,-250.00', '13/04/2026,Payment received,-250.00', '14/04/2026,Shop,5'))).rows;
  assert.deepEqual(fromCard.map((r) => r.isDuplicate), [true, false, false]);
  assert.match(fromCard[0].duplicateReason, /transfer between your own accounts/);
  await post({ transactionDate: '2026-04-20', transactionType: 'TRANSFER', accountId: at.card, counterAccountId: at.bank, amount: 260, direction: 'IN', narration: 'Card bill' });
  const fromBank = (await upload(at.bank, csv('Date,Description,Paid out,Paid in', '19/04/2026,CAPITAL ON TAP,260.00,', '19/04/2026,OTHER,261.00,'), 'bank.csv')).rows;
  assert.deepEqual(fromBank.map((r) => r.isDuplicate), [true, false]);
  assert.equal((await getReconciliationReport(companyId, at.card)).ledgerCalculatedBalance, await balanceOf(at.card));
});

test('CARD FILE: interest with the lender\'s name in it is a cost, and the bill payment is not income', async () => {
  const dates = { companyId, datePreset: 'CUSTOM', startDate: '2026-05-01', endDate: '2026-05-31' };
  const entry = (direction, amount, narration, headName, subName) =>
    post({ transactionDate: '2026-05-10', transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE', accountId: at.card, amount, direction, narration, headId: at[headName]._id, subHeadId: at[subName]._id, categoryId: at[subName]._id });
  await entry('OUT', 43.2, 'Capital on Tap card Interest Charge', 'Admin Expenses', 'Bank Charges');
  await entry('IN', 900, 'Payment received', 'Loan', 'Capital on Tap');
  const { summary } = await calculateProfitAndLoss(dates);
  assert.equal(summary.operatingExpenses, 43.2);
  assert.equal(summary.totalIncome, 0);
});
