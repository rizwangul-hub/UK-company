import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectTestDatabase } from './helpers/testDatabase.js';
import { createAccount, executeTransfer, getAccounts, updateAccount } from '../src/controllers/accountController.js';
import { getLedgerEntities } from '../src/controllers/ledgerController.js';
import Account from '../src/models/Account.js';
import Transaction from '../src/models/Transaction.js';
import { buildAllLedgers } from '../src/services/allLedgerService.js';
import { buildCashFlow } from '../src/services/cashFlowService.js';
import { postLedgerTransaction } from '../src/services/ledgerService.js';
import { buildMonthlyReport } from '../src/services/monthlyReportService.js';
import { monthlyReportExcel, monthlyReportPdf } from '../src/services/monthlyReportExport.js';
import { calculateProfitAndLoss } from '../src/services/profitLossService.js';
import { cardOwed, moneyHeld } from '../src/utils/accountTypes.js';

const companyId = 'old-street';
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);
const at = {};

const call = async (handler, { body = {}, params = {}, query = {} } = {}) => {
  const out = { status: 200 };
  const res = { status(code) { out.status = code; return res; }, json(data) { out.body = data; return res; } };
  await handler({ companyId, body, params, query }, res);
  return out;
};
const balanceOf = async (id) => (await Account.findById(id).lean()).currentBalance;
const totals = async () => (await call(getAccounts)).body.data.totals;
const line = (report, id, label) => report.tables.find((t) => t.id === id).rows.find((r) => r.cells[0] === label)?.cells;

before(async () => {
  await connectTestDatabase();
  await Promise.all([Account, Transaction].map((model) => model.deleteMany({ companyId })));
  const open = async (body) => (await call(createAccount, { body })).body.data._id;
  at.bank = await open({ name: 'Main Account', accountType: 'BANK', openingBalance: 1000 });
  at.cash = await open({ name: 'Cash Box', accountType: 'CASH', openingBalance: 50 });
  at.card = await open({ name: 'Company Card', accountType: 'CARD', openingBalance: -100 });
});
after(() => mongoose.disconnect());

test('CARD: an expense makes the debt bigger and a transfer from the bank pays it back', async () => {
  await postLedgerTransaction({ companyId, transactionDate: today, transactionType: 'EXPENSE', accountId: at.card, amount: 250.55, direction: 'OUT', head: 'Admin Expenses', subHead: 'Repairs', narration: 'Office supplies' });
  assert.equal(await balanceOf(at.card), -350.55);
  assert.deepEqual(await totals(), { totalLiquidity: 1050, bankBalance: 1000, cashBalance: 50, cardOwed: 350.55 });

  const paid = await call(executeTransfer, { body: { fromAccountId: String(at.bank), toAccountId: String(at.card), amount: 200, transferDate: today } });
  assert.ok(paid.status < 300, JSON.stringify(paid.body));
  assert.equal(await balanceOf(at.card), -150.55);
  assert.deepEqual(await totals(), { totalLiquidity: 850, bankBalance: 800, cashBalance: 50, cardOwed: 150.55 });
});

test('CARD: the balance sheet shows the debt as a liability and still balances', async () => {
  const report = await buildMonthlyReport(companyId, { from: month, to: month });
  assert.deepEqual(line(report, 'balance-sheet', 'Cash at bank and in hand').slice(1, 4), [1050, -200, 850]);
  assert.deepEqual(line(report, 'balance-sheet', 'Credit cards owed').slice(1, 4), [100, 50.55, 150.55]);
  assert.equal(line(report, 'balance-sheet', 'NET ASSETS (assets less liabilities)')[3], 699.45);
  assert.equal(line(report, 'balance-movements', 'Credit cards owed')[1], 50.55);
  assert.equal(report.totals.cash, 850);
  for (const check of report.checks.filter((c) => c.type === 'money')) assert.equal(check.value, 0, check.label);
  assert.ok((await monthlyReportExcel(report)).length > 1000);
  assert.ok((await monthlyReportPdf(report)).length > 1000);
});

test('CARD: only the expense is a cost, and the bill payment is not', async () => {
  const pnl = await calculateProfitAndLoss({ companyId, startDate: today, endDate: today });
  assert.equal(pnl.summary.operatingExpenses, 250.55);
});

test('CARD: the cash flow starts from the bank only, and All Ledger names the card', async () => {
  assert.equal((await buildCashFlow(companyId)).balance, 800);
  const group = (await buildAllLedgers(companyId, { from: today, to: today })).groups.find((g) => g.key === 'accounts');
  assert.match(group.ledgers.find((l) => l.name === 'Company Card').note, /^Credit card/);
  assert.match(group.ledgers.find((l) => l.name === 'Main Account').note, /^Bank/);
  assert.equal(group.total?.label ?? group.total, 'Bank and cash less credit cards owed');
  const lists = (await call(getLedgerEntities)).body.data;
  const card = (lists.entities || lists).bankAccounts.find((a) => a.name === 'Company Card');
  assert.equal(card.subtext, 'Credit card · Owed: £150.55');
});

test('CARD: a bank account can be turned into a card without changing its balance', async () => {
  const made = (await call(createAccount, { body: { name: 'Second Card', accountType: 'BANK', openingBalance: -20 } })).body.data;
  const before1 = await totals();
  assert.equal(before1.bankBalance, 780);
  const saved = await call(updateAccount, { params: { id: made._id }, body: { accountType: 'CARD', currentBalance: -20, openingBalance: -20 } });
  assert.equal(saved.status, 200);
  assert.deepEqual(await totals(), { totalLiquidity: 850, bankBalance: 800, cashBalance: 50, cardOwed: 170.55 });
  const wrong = await call(updateAccount, { params: { id: made._id }, body: { accountType: 'LOAN' } });
  assert.equal(wrong.status, 400);
});

test('CARD: an overpaid card is a minus debt, and no cards means nothing owed', () => {
  assert.equal(cardOwed([{ accountType: 'CARD', currentBalance: 5 }]), -5);
  assert.ok(Object.is(cardOwed([{ accountType: 'BANK', currentBalance: 5 }]), 0));
  assert.equal(moneyHeld([{ accountType: 'BANK', currentBalance: 5 }, { accountType: 'CARD', currentBalance: -3 }, {}]), 5);
});
