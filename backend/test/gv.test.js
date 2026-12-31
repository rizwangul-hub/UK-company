import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
const { connectTestDatabase } = await import('./helpers/testDatabase.js');
const load = async (name) => (await import(`../src/models/${name}.js`)).default;
const [Property, Unit, Tenant, Lease, Category, Account, Transaction, Voucher] = await Promise.all(
  ['Property', 'Unit', 'Tenant', 'TenancyAgreement', 'Category', 'Account', 'Transaction', 'Voucher'].map(load));
const { postLedgerTransaction, updateComprehensiveTransaction, deleteLedgerTransaction, restoreLedgerTransaction, recalculateAccountBalance } = await import('../src/services/ledgerService.js');
const { createGv } = await import('../src/services/gvService.js');
const { calculateProfitAndLoss } = await import('../src/services/profitLossService.js');
const { buildMonthlyReport } = await import('../src/services/monthlyReportService.js');
const { loadRentAccounts, runRentAccounts, buildTenantLedger } = await import('../src/services/rentAccountService.js');
const { allocateRent } = await import('../src/services/rentBillService.js');
const { buildLedgerReportData, generateExcelReport, generatePdfReport } = await import('../src/services/reportExportService.js');
const { queryEntityLedger, permanentlyDeleteTransactions, getTransactionById, recordGv, getTransactions } = await import('../src/controllers/ledgerController.js');
const { getDashboardStats, getPropertyProfitability } = await import('../src/controllers/reportController.js');

const companyId = 'global-standard'; // no other test file writes to it at the same time
const day = '2026-11-10';
const month = { datePreset: 'CUSTOM', startDate: '2026-11-01', endDate: '2026-11-30' };
const s = {}; // the records made below

const call = async (handler, req) => {
  let body;
  let status = 200;
  const res = { status(code) { status = code; return this; }, json(data) { body = data; return this; }, setHeader() {} };
  await handler({ companyId, query: {}, params: {}, body: {}, ...req }, res);
  return { status, ...body };
};
const ledger = async (query) => (await call(queryEntityLedger, { query: { ...month, ...query } })).data;
const profit = async () => (await calculateProfitAndLoss({ companyId, ...month })).summary;
const gv = (extra = {}) => createGv({
  companyId, transactionDate: day, amount: 30, fromCategoryId: s.rent._id, toCategoryId: s.repairs._id,
  propertyId: s.property._id, unitId: s.flat._id, narration: 'Boiler repair paid by the agent', ...extra,
});
const owed = async () => {
  const { accounts } = await loadRentAccounts(companyId, new Date('2026-11-30'));
  return runRentAccounts(accounts.filter((a) => a.tenantId === String(s.tenant._id))).closingBalance;
};
const bank = async () => (await Account.findById(s.account._id)).currentBalance;
const clean = async () => {
  const properties = await Property.distinct('_id', { name: /^GVT / });
  const accounts = await Account.distinct('_id', { name: /^GVT / });
  const tenants = await Tenant.distinct('_id', { fullName: /^GVT / });
  const heads = await Category.distinct('_id', { code: /^GVT/ });
  const mine = { companyId, $or: [{ accountId: { $in: accounts } }, { propertyId: { $in: properties } }, { categoryId: { $in: heads } }] };
  await Voucher.deleteMany({ _id: { $in: await Transaction.distinct('voucherId', mine) } });
  await Promise.all([Transaction.deleteMany(mine), Lease.deleteMany({ tenantId: { $in: tenants } }), Tenant.deleteMany({ _id: { $in: tenants } }),
    Unit.deleteMany({ propertyId: { $in: properties } }), Property.deleteMany({ _id: { $in: properties } }),
    Account.deleteMany({ _id: { $in: accounts } }), Category.deleteMany({ _id: { $in: heads } })]);
};

before(async () => {
  await connectTestDatabase();
  await clean();
  const head = (name, type, extra) => Category.create({ companyId, name, type, code: `GVT-${name}`, isMainHead: true, ...extra });
  const sub = (name, parent, extra) => Category.create({ companyId, name, type: parent.type, code: `GVT-${name}`, parentCategoryId: parent._id, ...extra });
  s.income = await head('GVT Income', 'INCOME');
  s.admin = await head('GVT Admin Expenses', 'OPERATING_EXPENSE');
  s.rent = await sub('Rent', s.income, { isRentalHead: true });
  s.repairs = await sub('GVT Repairs', s.admin);
  s.insurance = await sub('GVT Insurance', s.admin);
  s.property = await Property.create({ companyId, name: 'GVT House', addressLine1: '1 Test Road', city: 'London', postcode: 'E1 1AA' });
  [s.flat, s.shop] = await Unit.create([{ companyId, propertyId: s.property._id, unitName: 'GVT Flat' }, { companyId, propertyId: s.property._id, unitName: 'GVT Shop' }], { ordered: true });
  s.tenant = await Tenant.create({ companyId, fullName: 'GVT Tenant', email: 'gvt@example.com', phone: '0' });
  await Lease.create({ companyId, agreementRef: 'GVT-1', tenantId: s.tenant._id, propertyId: s.property._id, unitId: s.flat._id, startDate: '2026-11-01', endDate: '2027-10-31',
    rentAmount: 100, rentDueDay: 1, paymentFrequency: 'MONTHLY', status: 'ACTIVE' });
  s.account = await Account.create({ companyId, name: 'GVT Bank', bankName: 'Test', accountType: 'BANK' });
  // The agent sends £70 of the £100 rent.
  await postLedgerTransaction({ companyId, transactionDate: day, transactionType: 'INCOME', accountId: s.account._id, categoryId: s.rent._id,
    amount: 70, direction: 'IN', propertyId: s.property._id, unitId: s.flat._id, narration: 'Rent from agent' });
});
after(async () => {
  await clean();
  await mongoose.disconnect();
});

test('GV: rent 100, agent sends 70 and spends 30, so the rent is 100, the repair 30 and the bank still 70', async () => {
  assert.equal(await owed(), 30);
  const before = { profit: await profit(), dashboard: (await call(getDashboardStats, { query: { month: '2026-11' } })).data.monthly };
  const [from, to] = await gv();
  assert.match(from.voucherNo, /^UK-GV-\d{6}-\d{4}$/);
  assert.equal(from.voucherNo, to.voucherNo);

  assert.equal(await owed(), 0);
  assert.equal(await bank(), 70);
  assert.equal(await recalculateAccountBalance(s.account._id, companyId), 70);

  const now = await profit();
  assert.deepEqual([now.totalIncome - before.profit.totalIncome, now.operatingExpenses - before.profit.operatingExpenses], [30, 30]);
  const report = await buildMonthlyReport(companyId, { from: '2026-11', to: '2026-11' });
  assert.deepEqual([report.totals.rent, report.totals.expenses, report.totals.outstandingRent], [100, 30, 0]);

  const dashboard = (await call(getDashboardStats, { query: { month: '2026-11' } })).data;
  assert.deepEqual([dashboard.monthly.moneyIn, dashboard.monthly.moneyOut], [before.dashboard.moneyIn, before.dashboard.moneyOut]); // no money moved
  assert.equal(dashboard.monthly.rentCollected, 100);

  const tenant = await ledger({ type: 'TENANT', entityId: String(s.tenant._id) });
  assert.equal(tenant.summary.closingBalance, 0);
  const row = tenant.entries.find((e) => e.voucherNo === from.voucherNo);
  assert.deepEqual([row.credit, row.description, row.transactionId], [30, 'GV: Boiler repair paid by the agent', String(from._id)]);

  const property = await ledger({ type: 'PROPERTY', entityId: String(s.property._id) });
  assert.deepEqual(property.entries.filter((e) => e.voucherNo === from.voucherNo).map((e) => [e.credit, e.debit, e.drAccount, e.crAccount]), [[30, 0, 'GV', 'Rent'], [0, 30, 'GVT Repairs', 'GV']]);
  assert.equal(property.summary.closingBalance, 70);
  assert.equal((await ledger({ type: 'BANK', entityId: String(s.account._id) })).entries.length, 1);
  assert.equal((await ledger({ type: 'ACCOUNT_HEAD', entityId: String(s.repairs._id) })).summary.closingBalance, 30);
  assert.equal((await ledger({ type: 'RENT' })).summary.closingBalance, 100);

  const profitability = (await call(getPropertyProfitability, { query: month })).data.properties.find((p) => p.name === 'GVT House');
  assert.deepEqual([profitability.rentalIncome, profitability.operatingExpenses], [100, 30]);
  const opened = (await call(getTransactionById, { params: { id: String(from._id) } })).data;
  assert.equal(opened.gvOtherHead, 'GVT Admin Expenses · GVT Repairs');
});

test('GV: opened from either side, an edit changes both sides', async () => {
  const [from, to] = await Transaction.find({ companyId, gvKind: { $ne: null } }).sort({ direction: 1 });
  const saved = await updateComprehensiveTransaction({ transactionId: to._id, companyId, updateData: { amount: 25, narration: 'New tap', subHeadId: String(s.insurance._id), accountId: String(s.account._id) } });
  assert.deepEqual([saved.amount, saved.subHead, saved.accountId ?? null], [25, 'GVT Insurance', null]); // it can never be put on a bank account
  const other = await Transaction.findById(from._id);
  assert.deepEqual([other.amount, other.narration, other.subHead], [25, 'New tap', 'Rent']);
  assert.equal(other.auditHistory.at(-1).changes.amount.from, 30);
  assert.equal((await Voucher.findById(from.voucherId)).totalAmount, 25);
  assert.equal(await owed(), 5);
  assert.equal(await bank(), 70);
  await assert.rejects(updateComprehensiveTransaction({ transactionId: to._id, companyId, updateData: { propertyId: null } }), /Choose the property/);
  await updateComprehensiveTransaction({ transactionId: from._id, companyId, updateData: { amount: 30 } });
  assert.deepEqual((await Transaction.find({ voucherId: from.voucherId })).map((t) => t.amount), [30, 30]);
});

test('GV: delete, restore and permanent delete take both sides', async () => {
  const pair = await Transaction.find({ companyId, gvKind: { $ne: null } });
  const states = async () => (await Transaction.find({ voucherId: pair[0].voucherId })).map((t) => t.isDeleted);
  await deleteLedgerTransaction({ transactionId: pair[1]._id, companyId });
  assert.deepEqual(await states(), [true, true]);
  assert.deepEqual([await owed(), await bank()], [30, 70]);
  await restoreLedgerTransaction({ transactionId: pair[0]._id, companyId });
  assert.deepEqual(await states(), [false, false]);
  assert.deepEqual([await owed(), await bank()], [0, 70]);
  await deleteLedgerTransaction({ transactionId: pair[0]._id, companyId });
  assert.equal((await call(permanentlyDeleteTransactions, { body: { ids: [String(pair[0]._id)] } })).status, 200);
  assert.deepEqual(await states(), []);
});

test('GV: a cost moved between two expense heads leaves the profit as it was', async () => {
  const before = await profit();
  const [from] = await gv({ fromCategoryId: s.repairs._id, toCategoryId: s.insurance._id });
  assert.equal((await profit()).operatingExpenses, before.operatingExpenses);
  assert.equal((await profit()).totalIncome, before.totalIncome);
  assert.equal((await ledger({ type: 'ACCOUNT_HEAD', entityId: String(s.repairs._id) })).summary.closingBalance, -30);
  assert.equal((await ledger({ type: 'ACCOUNT_HEAD', entityId: 'ALL_EXPENSES' })).entries.filter((e) => e.voucherNo === from.voucherNo).length, 2);
  assert.equal((await ledger({ type: 'OTHER_INCOME', entityId: 'ALL_INCOME' })).entries.filter((e) => e.voucherNo === from.voucherNo).length, 0);
  assert.equal((await call(getTransactions, { query: { type: 'EXPENSE', search: 'boiler' } })).data.transactions.length, 2);
  const report = await buildLedgerReportData({ companyId, scope: 'ACCOUNT_HEAD', entityId: 'ALL_EXPENSES', ...month });
  assert.deepEqual([report.summary.totalOperatingExpenses, report.entries.filter((e) => e.accountName === 'GV').length], [0, 2]);
  await deleteLedgerTransaction({ transactionId: from._id, companyId });
});

test('GV: rent taken away again is owed by the tenant again, on screen and in the files', async () => {
  const [, to] = await gv({ fromCategoryId: s.repairs._id, toCategoryId: s.rent._id, amount: 20 });
  assert.equal(await owed(), 50);
  const period = { periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30') };
  const statement = await buildTenantLedger({ companyId, tenant: s.tenant, ...period });
  assert.deepEqual([statement.totalReceived, statement.entries.find((e) => e.voucherNo === to.voucherNo).received], [50, -20]);
  assert.equal((await ledger({ type: 'RENT' })).summary.closingBalance, 50);
  const { accounts } = await loadRentAccounts(companyId, new Date('2026-11-30'));
  assert.equal(allocateRent(accounts.find((a) => a.tenantId === String(s.tenant._id))).get('2026-11'), 50);
  for (const filters of [{ scope: 'TENANT', entityId: String(s.tenant._id) }, { scope: 'PROPERTY', entityId: String(s.property._id) }, { scope: 'COMPLETE' }]) {
    const data = await buildLedgerReportData({ companyId, ...filters, ...month });
    assert.ok((await generateExcelReport(data)) && (await generatePdfReport(data)));
  }
  await deleteLedgerTransaction({ transactionId: to._id, companyId });
});

test('GV: what is missing or wrong is said, and nothing is saved', async () => {
  const count = () => Transaction.countDocuments({ companyId });
  const before = await count();
  await assert.rejects(gv({ toCategoryId: s.rent._id }), /different heads/);
  await assert.rejects(gv({ toCategoryId: '' }), /"Put to" side/);
  await assert.rejects(gv({ amount: 'abc' }), /more than zero/);
  await assert.rejects(gv({ amount: 0 }), /more than zero/);
  await assert.rejects(gv({ transactionDate: '' }), /date is not valid/);
  await assert.rejects(gv({ narration: ' ' }), /details/);
  await assert.rejects(gv({ propertyId: '', unitId: '' }), /Choose the property/);
  await assert.rejects(gv({ unitId: '' }), /Choose the unit/);
  await assert.rejects(gv({ unitId: String(s.property._id) }), /not in the chosen property/);
  assert.equal((await call(recordGv, { body: { amount: 5 } })).status, 400);
  assert.equal(await count(), before);
  // An ordinary entry still needs its bank account.
  await assert.rejects(Transaction.create({ companyId, transactionDate: day, voucherNo: 'GVT-X', amount: 1, narration: 'x' }), /Account is required/);
});
