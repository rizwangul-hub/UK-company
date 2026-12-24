import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import Agent from '../src/models/Agent.js';
import Property from '../src/models/Property.js';
import RentPayment from '../src/models/RentPayment.js';
import RentSchedule from '../src/models/RentSchedule.js';
import Category from '../src/models/Category.js';
import TenancyAgreement from '../src/models/TenancyAgreement.js';
import Transaction from '../src/models/Transaction.js';
import Unit from '../src/models/Unit.js';
import { missingSettlementOps, monthsBetween, summariseSettlement, sumTotals } from '../src/services/agentService.js';
import { agentReportExcel, agentReportPdf } from '../src/services/agentReportService.js';
import { buildLandlordStatementData } from '../src/services/landlordStatementService.js';

const settlement = (extra = {}) => ({ expectedAmount: 1000, dueDate: new Date('2026-12-01'), payments: [], ...extra });
const chain = (rows) => ({ populate() { return this; }, sort() { return this; }, select() { return this; }, lean: async () => rows });

test('AGENTS: settlement deducts approved expenses and tracks payment status', () => {
  assert.deepEqual(summariseSettlement(settlement(), 0, '2026-12-01').status, 'PENDING');
  assert.deepEqual(summariseSettlement(settlement(), 0, '2026-12-02').status, 'OVERDUE');
  assert.deepEqual(summariseSettlement(settlement({ payments: [{ amount: 300 }] }), 200, '2026-12-22'),
    { expected: 1000, expenses: 200, net: 800, paid: 300, remaining: 500, credit: 0, status: 'PARTIAL' });
  assert.deepEqual(summariseSettlement(settlement({ payments: [{ amount: 300 }, { amount: 600 }] }), 200),
    { expected: 1000, expenses: 200, net: 800, paid: 900, remaining: 0, credit: 100, status: 'PAID' });
  assert.equal(summariseSettlement(settlement(), 1500).net, 0);
  assert.equal(summariseSettlement(settlement({ expectedAmount: 0.3, payments: [{ amount: 0.1 }, { amount: 0.2 }] })).status, 'PAID');
});

test('AGENTS: monthly settlements cover each month once and skip inactive or £0 properties', () => {
  assert.deepEqual(monthsBetween('2026-11', '2027-01'), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(monthsBetween('2027-02', '2027-01'), []);
  const link = (propertyId, monthlyAmount) => ({ propertyId, monthlyAmount, dueDay: 5, startMonth: '2026-11' });
  const ops = missingSettlementOps('old-street', [{ _id: 'a', properties: [link('p1', 500), link('p2', 0), link('gone', 500)] }], new Set(['p1', 'p2']), '2026-12');
  assert.equal(ops.length, 2);
  assert.deepEqual(ops[0].updateOne.filter, { companyId: 'old-street', propertyId: 'p1', billingMonth: '2026-11' });
  assert.equal(ops[0].updateOne.update.$setOnInsert.dueDate.toISOString(), '2026-11-05T00:00:00.000Z');
});

test('AGENTS: landlord statement uses the agent amount as fee, otherwise £50', async (t) => {
  const property = (_id, contractualRent) => ({ _id, companyId: 'old-street', name: _id, contractualRent });
  t.mock.method(Property, 'find', () => chain([property('p1', 1000), property('p2', 1000), property('p3', 0)]));
  t.mock.method(RentPayment, 'find', () => chain([]));
  t.mock.method(RentSchedule, 'find', () => chain([]));
  for (const model of [TenancyAgreement, Transaction, Unit]) t.mock.method(model, 'find', () => chain([]));
  t.mock.method(RentPayment, 'distinct', async () => []);
  t.mock.method(Category, 'distinct', async () => []);
  t.mock.method(Agent, 'find', () => chain([{ properties: [{ propertyId: 'p1', monthlyAmount: 75 }] }]));
  const { byCompany } = await buildLandlordStatementData('old-street', { endMonth: '2026-12' });
  assert.deepEqual(byCompany.get('old-street').map((r) => r.mFee), [-75, -50, 0]);
});

test('AGENTS: Excel and PDF reports are valid, including when empty', async () => {
  const row = { billingMonth: '2026-12', propertyName: '=Bad()', tenantName: 'T', dueDate: new Date('2026-12-01'), ...summariseSettlement(settlement({ payments: [{ amount: 300 }] }), 200) };
  const base = { companyId: 'old-street', companyName: 'Old Street', agent: { fullName: 'Test Agent' }, period: 'All months' };
  const report = {
    ...base,
    settlements: [row],
    expenses: [{ date: new Date('2026-12-03'), billingMonth: '2026-12', category: 'Repairs', description: 'Boiler', status: 'APPROVED', amount: 200, propertyId: { name: 'P' } }],
    totals: sumTotals([row]),
  };
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await agentReportExcel(report));
  const sheet = wb.getWorksheet('Agent Payments');
  assert.equal(sheet.getCell('B5').value, "'=Bad()");
  assert.equal(sheet.getCell('I5').value, 500);
  assert.equal(sheet.getCell('I6').value.formula, 'SUM(I5:I5)');
  assert.equal(wb.getWorksheet('Agent Expenses').getCell('G5').value, 200);
  const empty = { ...base, settlements: [], expenses: [], totals: sumTotals([]) };
  assert.ok((await agentReportExcel(empty)).length > 1000);
  for (const r of [report, empty]) assert.equal((await agentReportPdf(r)).subarray(0, 4).toString(), '%PDF');
});
