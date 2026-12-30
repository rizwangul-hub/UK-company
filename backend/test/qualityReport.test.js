import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import '../src/config/env.js';
import { connectTestDatabase } from './helpers/testDatabase.js';
import { portfolioValue, propertyValue } from '../src/utils/valuation.js';
import { findMissingCertificates } from '../src/services/certificateService.js';
import { calculateProfitAndLoss, classifyTransaction, parsePnLDateRange } from '../src/services/profitLossService.js';
import { composeExpenseLedgers } from '../src/services/expenseLedgerService.js';
import { getDashboardStats, getFinancialYearReport } from '../src/controllers/reportController.js';
import { getComplianceOverview } from '../src/controllers/complianceController.js';
import Account from '../src/models/Account.js';
import Property from '../src/models/Property.js';
import PropertyDocument from '../src/models/PropertyDocument.js';
import Transaction from '../src/models/Transaction.js';

const companyId = 'homewards';
const ids = { companyId };
const clean = () => Promise.all([Account, Property, PropertyDocument, Transaction].map((m) => m.deleteMany(ids)));
const call = async (handler, query = {}) => {
  let code = 200;
  let body;
  const res = { status(c) { code = c; return this; }, json(b) { body = b; return this; } };
  await handler({ companyId, query, params: {} }, res);
  assert.equal(code, 200, JSON.stringify(body));
  return body.data;
};

before(async () => {
  await connectTestDatabase();
  await clean();
  const account = await Account.create({ companyId, name: 'QR bank', accountType: 'BANK', currentBalance: 0 });
  const property = await Property.create({ companyId, name: 'QR house', addressLine1: '1 Test Road', city: 'London', postcode: 'E1 1AA', contractualRent: 1000, currentValuation: 1000 });
  let n = 0;
  const add = (day, direction, amount, head, subHead) => Transaction.create({
    companyId, accountId: account._id, propertyId: property._id, voucherNo: `QR-${++n}`, status: 'POSTED', direction, amount, head, subHead,
    transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE', transactionDate: new Date(`${day}T12:00:00Z`), narration: 'QR',
  });
  await add('2026-11-01', 'IN', 700, 'Income', 'Rent');
  await add('2026-12-02', 'IN', 1000, 'Income', 'Rent');
  await add('2026-12-03', 'OUT', 100, 'Admin Expenses', 'Repair and Maintainance');
  await add('2026-12-04', 'OUT', 50, 'Mortgage', 'Interest Expenses');
  await add('2026-12-05', 'OUT', 200, 'Admin Expenses', 'Corporation Tax');
  await add('2026-12-06', 'OUT', 5000, 'Loan', 'Intra Company Loan');
  await PropertyDocument.create({ companyId, propertyId: property._id, category: 'SAFETY_COMPLIANCE', title: 'Gas safety certificate', expiryDate: new Date(Date.now() - 10 * 86400000) });
});
after(async () => {
  await clean();
  await mongoose.disconnect();
});

test('VALUES: about one month of rent is not a property value, and equity waits for every value', () => {
  assert.equal(propertyValue({ contractualRent: 1000, currentValuation: 1000 }), null);
  assert.equal(propertyValue({ contractualRent: 1000, currentValuation: 250000 }), 250000);
  assert.equal(propertyValue({ contractualRent: 12000, rentFrequency: 'ANNUALLY', currentValuation: 12000 }), 12000);
  assert.equal(propertyValue({}), null);
  const good = { contractualRent: 1000, currentValuation: 200000 };
  assert.deepEqual(portfolioValue([good, { contractualRent: 500 }], 100000), { total: 200000, valuedCount: 1, equity: null, ltv: null });
  assert.deepEqual(portfolioValue([good], 250000), { total: 200000, valuedCount: 1, equity: -50000, ltv: 125 });
  assert.deepEqual(portfolioValue([], 0), { total: 0, valuedCount: 0, equity: null, ltv: null });
});

test('CERTIFICATES: a document, a saved date or a whole-building document counts', () => {
  const properties = [{ _id: 'a', name: 'A' }, { _id: 'b', name: 'B', compliance: { epcExpiryDate: '2030-01-01' } }];
  const units = [{ _id: 'b1', propertyId: 'b', unitName: 'B1' }, { _id: 'b2', propertyId: 'b', unitName: 'B2' }];
  const documents = [
    { propertyId: 'a', title: 'EICR 2026' }, { propertyId: 'a', title: 'Gas Safety' }, { propertyId: 'a', title: 'EPC' },
    { propertyId: 'b', title: 'Electrical report' }, { propertyId: 'b', unitId: 'b1', title: 'Gas CP12' },
  ];
  assert.deepEqual(findMissingCertificates({ properties, units, documents }), [{ propertyId: 'b', name: 'B2', missing: ['Gas safety'] }]);
});

test('MONTHS: December is compared with the whole of November', () => {
  const range = parsePnLDateRange('CUSTOM', '2026-12-01', '2026-12-31');
  assert.equal(range.previousStart.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(range.previousEnd.toISOString(), '2026-11-30T23:59:59.999Z');
});

test('TAX: Corporation Tax is below profit before tax, and the totals still add up', async () => {
  assert.equal(classifyTransaction({ head: 'Admin Expenses', subHead: 'Corporation Tax', transactionType: 'EXPENSE', direction: 'OUT', amount: 5 }).classification, 'CORPORATION_TAX');
  const pnl = await calculateProfitAndLoss({ companyId, datePreset: 'CUSTOM', startDate: '2026-12-01', endDate: '2026-12-31' });
  const { operatingExpenses, financeCosts, corporationTax, profitBeforeTax, totalExpenses, netResult } = pnl.summary;
  assert.deepEqual({ operatingExpenses, financeCosts, corporationTax, profitBeforeTax, totalExpenses, netResult },
    { operatingExpenses: 100, financeCosts: 50, corporationTax: 200, profitBeforeTax: 850, totalExpenses: 350, netResult: 650 });
  assert.equal(pnl.comparison.previousNetProfit, 700);
  assert.equal(pnl.monthlyTrend.reduce((sum, m) => sum + m.netProfit, 0), 650);
  const ledgers = composeExpenseLedgers(pnl, { companyId, from: '2026-12-01', to: '2026-12-31' });
  assert.equal(ledgers.ledgers.reduce((sum, l) => sum + l.total, 0), ledgers.total);
  assert.equal(ledgers.groups.reduce((sum, g) => sum + g.total, 0), ledgers.total);

  const year = await call(getFinancialYearReport, { taxYear: '2026-2027' });
  assert.equal(year.mortgageInterestFinanceCosts, 50);
  assert.equal(year.profitBeforeTax, 1700 - 100 - 50);
  assert.equal(year.corporationTaxPaid, 200);
  assert.ok(!JSON.stringify(year).includes('section24'));
});

test('DASHBOARD: rent comes from the entries, loans are not running costs, and cash adds up', async () => {
  const { portfolio, monthly: m } = await call(getDashboardStats, { month: '2026-12' });
  assert.equal(m.rentCollected, 1000);
  assert.equal(m.expectedRent, 0, 'no lease is running, so no rent is expected');
  assert.equal(m.collectionRate, null);
  assert.equal(m.operatingExpenses, 100);
  assert.equal(m.mortgageInterestPaid, 50);
  assert.equal(m.corporationTaxPaid, 200);
  assert.deepEqual([m.moneyIn, m.moneyOut, m.netCashFlow], [1000, 5350, -4350]);
  assert.equal(portfolio.valuedCount, 0);
  assert.equal(portfolio.netEquity, null);
});

test('DOCUMENTS: an expired certificate reaches the dashboard', async () => {
  const data = await call(getComplianceOverview);
  assert.equal(data.summary.expiredCount, 1);
  assert.equal(data.summary.activeValid, 0);
  assert.equal(data.criticalAlerts[0].status, 'EXPIRED');
  assert.ok(data.criticalAlerts[0].daysUntilExpiry <= -9);
  assert.deepEqual(data.withoutCertificates.map((p) => p.missing), [['Electrical (EICR)', 'Energy (EPC)']]);
});
