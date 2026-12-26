import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeRentAccounts } from '../src/services/rentAccountService.js';
import { applyAccountsToBills } from '../src/services/rentBillService.js';

const property = { _id: 'p', name: 'Shop Road' };
const unit = { _id: 'u', unitName: 'Shop' };
const lease = (extra) => ({ _id: 'l', tenantId: 't', propertyId: property, unitId: unit, startDate: '2024-01-01', status: 'ACTIVE', rentAmount: 1000, rentDueDay: 1, accountStartDate: '2026-10-01', ...extra });
const bank = (transactionDate, amount, extra) => ({ _id: `${transactionDate}-${amount}`, transactionDate, amount, propertyId: property, unitId: unit, voucherNo: 'V', ...extra });
const bill = (billingMonth, extra) => ({
  _id: `b-${billingMonth}`, companyId: 'old-street', agreementId: 'l', tenantId: 't', propertyId: property, unitId: unit,
  billingMonth, dueDate: `${billingMonth}-01`, expectedAmount: 1000, paidAmount: 0, outstandingAmount: 1000, status: 'PENDING', ...extra,
});
const read = (bills, transactions, { leases = [lease()], payments = [] } = {}) => applyAccountsToBills(bills, composeRentAccounts({
  leases, schedules: bills, payments, transactions, unitCounts: new Map([['p', 1]]), now: new Date('2026-12-26'),
})).map((b) => [b.billingMonth, b.paidAmount, b.outstandingAmount, b.status]);
const three = () => [bill('2026-10'), bill('2026-11'), bill('2026-12')];

test('RENT BILLS: rent from the bank marks its month paid, and a part payment shows what is left', () => {
  assert.deepEqual(read(three(), [bank('2026-10-03', 1000), bank('2026-11-20', 1000), bank('2026-12-05', 400)]), [
    ['2026-10', 1000, 0, 'PAID'], ['2026-11', 1000, 0, 'PAID'], ['2026-12', 400, 600, 'PARTIAL'],
  ]);
});

test('RENT BILLS: a missed month stays unpaid while the month that was paid is not chased', () => {
  assert.deepEqual(read(three(), [bank('2026-10-03', 1000), bank('2026-12-05', 1000)]).map((b) => b[3]), ['PAID', 'PENDING', 'PAID']);
});

test('RENT BILLS: rent paid early counts for the next month, and extra rent pays the old debt', () => {
  assert.deepEqual(read(three(), [bank('2026-10-01', 1000), bank('2026-10-28', 1000), bank('2026-11-29', 1000)]).map((b) => b[3]), ['PAID', 'PAID', 'PAID']);
  const owing = { leases: [lease({ openingBalance: 500 })] };
  assert.deepEqual(read(three(), [bank('2026-10-02', 1000), bank('2026-11-02', 1500), bank('2026-12-02', 1000)], owing).map((b) => b[3]), ['PAID', 'PAID', 'PAID']);
  assert.deepEqual(read([bill('2026-12')], [bank('2026-10-02', 3000)]).map((b) => b[3]), ['PAID']);
  assert.deepEqual(read([bill('2026-10')], [], { leases: [lease({ openingBalance: -1000 })] }).map((b) => b[3]), ['PAID']);
});

test('RENT BILLS: rent less the agent commission is a full payment', () => {
  assert.deepEqual(read([bill('2026-12')], [bank('2026-12-05', 900)], { leases: [lease({ agentCommission: 100, accountStartDate: '2026-12-01' })] }), [['2026-12', 1000, 0, 'PAID']]);
});

test('RENT BILLS: a recorded receipt is not counted again from its bank entry', () => {
  const tx = bank('2026-12-05', 400);
  const payment = { _id: 'pay', tenantId: 't', agreementId: 'l', propertyId: property, unitId: unit, transactionId: tx._id, billingMonth: '2026-12', paymentDate: '2026-12-05', amount: 400 };
  assert.deepEqual(read([bill('2026-12', { paidAmount: 400, outstandingAmount: 600, status: 'PARTIAL' })], [tx], { payments: [payment], leases: [lease({ accountStartDate: '2026-12-01' })] }),
    [['2026-12', 400, 600, 'PARTIAL']]);
});

test('RENT BILLS: an amount marked paid by hand is never reduced, and the saved bill is not touched', () => {
  assert.deepEqual(read([bill('2026-12', { paidAmount: 700, outstandingAmount: 300, status: 'PARTIAL' })], [bank('2026-12-05', 200)]), [['2026-12', 700, 300, 'PARTIAL']]);
  const saved = [bill('2026-12')];
  read(saved, [bank('2026-10-03', 1000), bank('2026-11-03', 1000), bank('2026-12-05', 1000)]);
  assert.equal(saved[0].paidAmount, 0);
});

test('RENT BILLS: rent of another unit or another tenant never pays this bill', () => {
  assert.deepEqual(read([bill('2026-12')], [bank('2026-12-05', 1000, { propertyId: { _id: 'other' }, unitId: null })]).map((b) => b[3]), ['PENDING']);
  const leases = [lease({ _id: 'old', tenantId: 'gone', status: 'TERMINATED', endDate: '2026-11-30' }), lease({ startDate: '2026-12-01', accountStartDate: '2026-12-01' })];
  assert.deepEqual(read([bill('2026-12')], [bank('2026-11-05', 1000)], { leases }).map((b) => b[3]), ['PENDING']);
});

test('RENT BILLS: a bill without a tenant uses the lease, or the rent of its month when there is no lease', () => {
  const direct = bill('2026-12', { tenantId: null, agreementId: null });
  assert.deepEqual(read([direct], [bank('2026-12-05', 1000)], { leases: [lease({ accountStartDate: '2026-12-01' })] }).map((b) => b[3]), ['PAID']);
  assert.deepEqual(read([direct], [bank('2026-12-05', 950), bank('2026-11-05', 1000)], { leases: [] }), [['2026-12', 950, 50, 'PARTIAL']]);
});
