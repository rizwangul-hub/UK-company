import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { generatePdfReport } from '../src/services/reportExportService.js';

/** The words drawn in a PDFKit file, one string per text call. */
const textOf = (pdf) => {
  const out = [];
  const raw = pdf.toString('latin1');
  for (const match of raw.matchAll(/stream\r?\n/g)) {
    const start = match.index + match[0].length;
    let body;
    try { body = zlib.inflateSync(pdf.subarray(start, raw.indexOf('endstream', start))).toString('latin1'); } catch { continue; }
    for (const [, list] of body.matchAll(/\[([^\]]*)\] TJ/g)) {
      out.push([...list.matchAll(/<([0-9a-f]+)>/g)].map(([, hexText]) => Buffer.from(hexText, 'hex').toString('latin1')).join(''));
    }
  }
  return out;
};

const row = (over) => ({
  date: new Date('2026-02-11'), voucherNo: 'UK-RNT-202612-0239', narration: '127 Southend Road (Flat)', head: 'Income', subHead: 'Rent',
  categoryName: 'Income · Rent', propertyName: '127A Southend Road (Flat)', unitName: '127 Southend Road (Flat)', accountName: 'Main', moneyIn: 1150, moneyOut: 0, runningBalance: 1150, ...over,
});
const report = (over) => ({
  companyId: 'old-street', companyLegalName: 'Old Street Holdings Ltd', scope: 'PROPERTY', reportTitle: 'Property Ledger: X', generatedAt: new Date('2026-12-25'),
  entityDetails: { unitName: '127 Southend Road (Flat)', propertyId: { name: '127A Southend Road (Flat)', postcode: 'SS4 1HX' } },
  summary: { openingBalance: 0, totalMoneyIn: 1150, totalMoneyOut: 200, closingBalance: 950 },
  entries: [row({ tenantName: 'MILLY RENT' }), row({ date: new Date('2026-03-01'), narration: 'Boiler repair', subHead: 'Repairs', categoryName: 'Expenses · Repairs', moneyIn: 0, moneyOut: 200, runningBalance: 950 })],
  ...over,
});

test('LEDGER PDF: a property ledger says "Rent received" and uses the statement layout', async () => {
  const text = textOf(await generatePdfReport(report()));
  for (const word of ['Property Statement', 'Statement Transactions', 'Rent received', 'Payee', 'MILLY RENT', 'Debit', 'Credit', 'Running Total', '£1,150.00', 'From 11/02/2026 to 25/12/2026']) assert.ok(text.includes(word), word);
  assert.ok(!text.includes('Starting Balance'));
});

test('LEDGER PDF: a bank statement starts from the balance forward and shows an overdrawn balance in brackets', async () => {
  const text = textOf(await generatePdfReport(report({
    scope: 'BANK', isLiquidity: true, entityDetails: { name: 'Main', bankName: 'Barclays' }, periodStart: new Date('2026-02-01'),
    summary: { openingBalance: -1200, totalMoneyIn: 1150, totalMoneyOut: 0, closingBalance: -50 }, entries: [row({ runningBalance: -50 })],
  })));
  for (const word of ['Bank Statement', 'Starting Balance', '(£1,200.00)', '(£50.00)', 'Money In', 'Money Out', 'Closing Balance at 25/12/2026:']) assert.ok(text.includes(word), word);
});

test('LEDGER PDF: what all tenants owe is in brackets, and an empty ledger still opens', async () => {
  const owed = textOf(await generatePdfReport(report({
    scope: 'TENANT', isLiquidity: true, entityDetails: null, summary: { openingBalance: 0, totalMoneyIn: 0, totalMoneyOut: 500, closingBalance: 500 },
    entries: [row({ tenantName: 'PENNS', moneyIn: 0, moneyOut: 500, runningBalance: 500 })],
  })));
  for (const word of ['PENNS', '(£500.00)', 'Total Outstanding at 25/12/2026:']) assert.ok(owed.includes(word), word);
  assert.ok(!owed.includes('Starting Balance'));
  for (const scope of ['PROPERTY', 'BANK', 'MORTGAGE', 'HEAD', 'COMPLETE', undefined]) {
    const empty = textOf(await generatePdfReport({ companyId: 'old-street', scope, isLiquidity: scope === 'BANK', summary: {}, entries: [] }));
    assert.ok(empty.includes('No transactions match the selected period and filters.'), String(scope));
  }
});
