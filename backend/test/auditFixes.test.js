import test from 'node:test';
import assert from 'node:assert/strict';
import { accountMovement } from '../src/services/ledgerService.js';
import { ledgerSides } from '../src/services/ledgerScopes.js';
import { classifyTransaction } from '../src/services/profitLossService.js';
import { formatUKDate, sanitizeCell } from '../src/services/reportExportService.js';
import { endOfDayUtc, escapeRegex } from '../src/utils/queryHelpers.js';

test('a transfer moves the two accounts in opposite directions, whichever way it was entered', () => {
  const out = { accountId: 'a', counterAccountId: 'b', direction: 'OUT', amount: 40 };
  assert.deepEqual([accountMovement(out, 'a'), accountMovement(out, 'b'), accountMovement(out, 'c')], [-40, 40, 0]);
  const incoming = { ...out, direction: 'IN' };
  assert.deepEqual([accountMovement(incoming, 'a'), accountMovement(incoming, 'b')], [40, -40]);
});

test('rent received is a credit and money paid out is a debit in the property and rent ledgers', () => {
  assert.deepEqual(ledgerSides(1150, true), { debit: 0, credit: 1150 });
  assert.deepEqual(ledgerSides(200, false), { debit: 200, credit: 0 });
});

test('rent stays income when the tenant name contains a loan word', () => {
  const rent = {
    transactionType: 'INCOME', direction: 'IN', amount: 1000,
    categoryId: { type: 'INCOME', isRentalHead: true }, narration: 'Rent received from Mr Sloan',
  };
  assert.equal(classifyTransaction(rent).classification, 'INCOME');
  const loan = { ...rent, categoryId: { type: 'INCOME' }, narration: 'Director loan received' };
  assert.equal(classifyTransaction(loan).classification, 'EXCLUDED_LOAN');
});

test('a mortgage payment with a split is a finance cost even if the lender name says "Loans"', () => {
  const tx = { _id: 't1', transactionType: 'MORTGAGE_PAYMENT', direction: 'OUT', amount: 500, narration: 'Mortgage payment: Together Loans' };
  const splits = new Map([['t1', { interestAmount: 300, principalAmount: 180, feeAmount: 20 }]]);
  const result = classifyTransaction(tx, splits);
  assert.equal(result.classification, 'FINANCE_COST');
  assert.deepEqual([result.pnlAmount, result.principalAmountExcluded, result.operatingFeeAmount], [300, 180, 20]);
});

test('an operator override to internal transfer is kept out of profit and loss', () => {
  const tx = { transactionType: 'EXPENSE', direction: 'OUT', amount: 10, accountingClassification: 'INTERNAL_TRANSFER' };
  assert.equal(classifyTransaction(tx).isProfitLoss, false);
});

test('search text, dates and empty cells are handled safely', () => {
  assert.ok(new RegExp(escapeRegex('(urgent')).test('Boiler (urgent)'));
  assert.equal(endOfDayUtc('2026-06-30').toISOString(), '2026-06-30T23:59:59.999Z');
  assert.equal(formatUKDate('2026-06-30T23:59:59.999Z'), '30/06/2026');
  assert.equal(sanitizeCell('-'), '-');
  assert.equal(sanitizeCell('=1+1'), "'=1+1");
});
