import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { connectTestDatabase } from './helpers/testDatabase.js';
import Account from '../src/models/Account.js';
import Mortgage from '../src/models/Mortgage.js';
import MortgagePayment from '../src/models/MortgagePayment.js';
import Property from '../src/models/Property.js';
import TenancyAgreement from '../src/models/TenancyAgreement.js';
import Tenant from '../src/models/Tenant.js';
import Transaction from '../src/models/Transaction.js';
import Unit from '../src/models/Unit.js';
import { buildAllLedgers } from '../src/services/allLedgerService.js';
import { allLedgersExcel, allLedgersPdf } from '../src/services/allLedgerExport.js';
import { calculateProfitAndLoss } from '../src/services/profitLossService.js';
import { buildLedgerReportData } from '../src/services/reportExportService.js';

const companyId = 'old-street';
const other = 'sk-hamilton';
const period = { from: '2026-03-01', to: '2026-04-30' };
const models = [Account, Mortgage, MortgagePayment, Property, TenancyAgreement, Tenant, Transaction, Unit];
const at = {};
let report;

before(async () => {
  await connectTestDatabase();
  await Promise.all(models.map((model) => model.deleteMany({ companyId: { $in: [companyId, other] } })));
  // Straight into the collections: these tests are about reading, not about saving.
  const add = async (model, fields) => (await model.collection.insertOne({ companyId, createdAt: new Date(), updatedAt: new Date(), ...fields })).insertedId;
  at.bank = await add(Account, { name: 'Main Account', accountType: 'BANK', openingBalance: 1000, isActive: true });
  at.cash = await add(Account, { name: 'Cash Box', accountType: 'CASH', openingBalance: 50, isActive: true });
  at.house = await add(Property, { name: 'Zed House', isActive: true });
  at.block = await add(Property, { name: 'Alpha Block', isActive: true });
  at.houseUnit = await add(Unit, { unitName: 'Zed House', propertyId: at.house, isActive: true });
  at.flat = await add(Unit, { unitName: 'Flat 1', propertyId: at.block, isActive: true });
  await add(Unit, { unitName: 'Flat 2', propertyId: at.block, isActive: true });
  at.tenant = await add(Tenant, { fullName: 'Sample Tenant', isActive: true });
  await add(TenancyAgreement, { agreementRef: 'T1', tenantId: at.tenant, propertyId: at.house, unitId: at.houseUnit, startDate: new Date('2026-02-01'), accountStartDate: new Date('2026-02-01'), openingBalance: 0, rentAmount: 500, rentDueDay: 1, agentCommission: 0, paymentFrequency: 'MONTHLY', status: 'ACTIVE' });
  at.mortgage = await add(Mortgage, { propertyId: at.house, lenderName: 'Sample Bank', accountReference: 'M1', interestRate: 5, outstandingPrincipalBalance: 9000, status: 'ACTIVE' });

  let n = 0;
  const tx = (day, direction, amount, head, subHead, extra = {}) => add(Transaction, {
    voucherNo: `V-${++n}`, transactionDate: new Date(`${day}T12:00:00Z`), direction, amount, head, subHead, transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE',
    accountId: at.bank, status: 'POSTED', isDeleted: false, narration: `=${subHead}`, ...extra,
  });
  await tx('2026-02-05', 'IN', 500, 'Income', 'Rent', { propertyId: at.house });
  await tx('2026-03-05', 'IN', 400, 'Income', 'Rent', { propertyId: at.house });
  await tx('2026-03-06', 'IN', 700, 'Income', 'Rent', { propertyId: at.block, unitId: at.flat });
  await tx('2026-03-07', 'OUT', 60, 'Admin Expenses', 'Repairs', { propertyId: at.block });
  await tx('2026-03-08', 'OUT', 30, 'Admin Expenses', 'Bank Charges');
  await tx('2026-03-09', 'OUT', 200, 'Transfer', '', { transactionType: 'TRANSFER', counterAccountId: at.cash });
  await tx('2026-03-10', 'OUT', 10, 'Transfer', '', { transactionType: 'TRANSFER', counterAccountId: at.cash }); // two entries, ending on exactly 0
  await tx('2026-03-10', 'IN', 900, 'Others', 'Tenant Deposits Held', { propertyId: at.house });
  await tx('2026-03-11', 'OUT', 5000, 'Loan', 'Director Loan');
  await tx('2026-03-12', 'OUT', 75, 'Admin Expenses', 'Corporation Tax');
  await tx('2026-03-13', 'IN', 40, 'Income', 'Rent', { propertyId: at.house, accountId: null, gvKind: 'INCOME', transactionType: 'JV', voucherNo: 'JV-1' });
  await tx('2026-03-13', 'OUT', 40, 'Admin Expenses', 'Repairs', { propertyId: at.house, accountId: null, gvKind: 'EXPENSE', transactionType: 'JV', voucherNo: 'JV-1' });
  at.paid = await tx('2026-04-02', 'OUT', 350, 'Interest Expenses', 'Mortgage Interest', { propertyId: at.house, mortgageId: at.mortgage, transactionType: 'MORTGAGE_PAYMENT' });
  await add(MortgagePayment, { mortgageId: at.mortgage, transactionId: at.paid, paymentDate: new Date('2026-04-02'), interestAmount: 240, principalAmount: 100, feeAmount: 10, totalAmountPaid: 350, status: 'POSTED', isDeleted: false });
  await tx('2026-04-03', 'OUT', 99, 'Admin Expenses', 'Repairs', { status: 'VOID', isDeleted: true });
  await tx('2026-05-01', 'IN', 500, 'Income', 'Rent', { propertyId: at.house });
  await tx('2026-03-20', 'IN', 12345, 'Income', 'Rent', { companyId: other });
  report = await buildAllLedgers(companyId, period);
});
after(async () => {
  await Promise.all(models.map((model) => model.deleteMany({ companyId: { $in: [companyId, other] } })));
  await mongoose.disconnect();
});

const groupOf = (key) => report.groups.find((group) => group.key === key);
const ledgerOf = (key, name) => groupOf(key).ledgers.find((ledger) => ledger.name === name);

test('ALL LEDGERS: every section is there, from A to Z', () => {
  assert.deepEqual(report.groups.map((group) => group.name), ['Bank and Cash', 'Income', 'Expenses', 'Loans and Deposits', 'Properties', 'Tenants', 'Mortgages', 'All Transactions']);
  assert.deepEqual(groupOf('accounts').ledgers.map((ledger) => ledger.name), ['Cash Box', 'Main Account']);
  assert.deepEqual(groupOf('properties').ledgers.map((ledger) => ledger.name), ['Alpha Block: Flat 1', 'Alpha Block: whole building', 'Zed House', 'No property (company as a whole)']);
  assert.deepEqual(groupOf('other').ledgers.map((ledger) => ledger.name), ['Loan - Director Loan', 'Mortgage capital repaid', 'Others - Tenant Deposits Held', 'Transfers between own accounts']);
});

test('ALL LEDGERS: each ledger ends on the same figures as the ledger on its own', async () => {
  const single = async (scope, entityId) => (await buildLedgerReportData({ companyId, scope, entityId: String(entityId), datePreset: 'CUSTOM', startDate: period.from, endDate: period.to })).summary;
  for (const [scope, id, key, name] of [['BANK', at.bank, 'accounts', 'Main Account'], ['CASH', at.cash, 'accounts', 'Cash Box'], ['TENANT', at.tenant, 'tenants', 'Sample Tenant'], ['MORTGAGE', at.mortgage, 'mortgages', 'Zed House: Sample Bank']]) {
    const own = await single(scope, id);
    const ledger = ledgerOf(key, name);
    assert.deepEqual([ledger.start, ledger.end, ledger.count], [own.openingBalance, own.closingBalance, own.transactionCount], name);
  }
  for (const [id, name] of [[at.house, 'Zed House'], [at.flat, 'Alpha Block: Flat 1']]) {
    const own = await single('PROPERTY', id);
    const ledger = ledgerOf('properties', name);
    assert.deepEqual([ledger.totals[5], ledger.totals[6], ledger.count], [own.totalMoneyIn, own.totalMoneyOut, own.transactionCount], name);
  }
});

test('ALL LEDGERS: income and expenses agree with the profit and loss, and nothing is lost', async () => {
  const { summary } = await calculateProfitAndLoss({ companyId, datePreset: 'CUSTOM', startDate: period.from, endDate: period.to, includeComparison: false });
  assert.equal(groupOf('income').total.amount, summary.totalIncome);
  assert.equal(groupOf('expenses').total.amount, summary.totalExpenses);
  assert.equal(report.profitAndLoss.at(-1).amount, summary.netResult);
  assert.equal(ledgerOf('other', 'Others - Tenant Deposits Held').end, 900);
  assert.equal(groupOf('properties').ledgers.reduce((count, ledger) => count + ledger.count, 0), report.entryCount);
  // All money of the period: what the accounts gained is what is left in the complete list.
  const gained = groupOf('accounts').ledgers.reduce((sum, ledger) => sum + ledger.end - ledger.start, 0);
  assert.equal(Math.round(gained * 100), Math.round(ledgerOf('all', 'All Transactions').end * 100));
  assert.ok(!JSON.stringify(report).includes('12345'), 'no entry of another company');
});

test('EXCEL: every stored figure is the answer of its own formula, and every link opens a real ledger', async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await allLedgersExcel(report));
  assert.deepEqual(wb.worksheets.map((sheet) => sheet.name), ['Contents', 'Profit and Loss', 'Bank and Cash', 'Income', 'Expenses', 'Loans and Deposits', 'Properties', 'Tenants', 'Mortgages', 'All Transactions']);
  const read = (sheet, address) => {
    const { value } = sheet.getCell(address);
    return value?.formula ? work(sheet, value.formula) : Number(value) || 0;
  };
  const work = (sheet, formula) => [...formula.matchAll(/([+-]?)(?:SUM\(([A-Z])(\d+):[A-Z](\d+)\)|(?:'([^']+)'!)?([A-Z]\d+)|(\d+))/g)].reduce((total, [, sign, column, first, last, tab, cell, number]) => {
    const amount = column ? Array.from({ length: last - first + 1 }, (_, i) => read(sheet, `${column}${Number(first) + i}`)).reduce((a, b) => a + b, 0)
      : cell ? read(tab ? wb.getWorksheet(tab) : sheet, cell) : Number(number);
    return total + (sign === '-' ? -amount : amount);
  }, 0);
  let formulas = 0;
  let links = 0;
  for (const sheet of wb.worksheets) {
    sheet.eachRow((row) => row.eachCell((cell) => {
      if (cell.master !== cell || !cell.value?.formula) return;
      const { value: { formula }, result } = cell;
      const link = /^HYPERLINK\("#'([^']+)'!([A-Z]\d+)","(.*)"\)$/.exec(formula);
      if (link) {
        links += 1;
        const target = String(wb.getWorksheet(link[1]).getCell(link[2]).value);
        if (sheet.name === 'Contents' && link[1] !== 'Profit and Loss') assert.ok(target.startsWith(link[3]), `${link[3]} opens ${target}`);
      } else {
        formulas += 1;
        assert.ok(Number.isFinite(result), `${sheet.name} ${cell.address} has no answer: ${result}`);
        assert.equal(Math.round(work(sheet, formula) * 100), Math.round((result || 0) * 100), `${sheet.name} ${cell.address} ${formula}`);
      }
    }));
  }
  assert.ok(formulas > 40 && links > 20);
  assert.match(String(wb.getWorksheet('All Transactions').getCell('C7').value), /^'=/); // never run as a formula
});

test('PDF: opens, also for a period with nothing in it', async () => {
  const empty = await buildAllLedgers(companyId, { from: '2020-01-01', to: '2020-01-31' });
  for (const one of [report, empty]) {
    assert.equal((await allLedgersPdf(one)).subarray(0, 5).toString(), '%PDF-');
    assert.ok((await allLedgersExcel(one)).length > 0);
  }
  await assert.rejects(buildAllLedgers(companyId, { from: '2026-04-01', to: '2026-03-01' }), /must not be before/);
});
