import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeReportEmail, reportRecipient } from '../src/services/reportEmailService.js';

const file = (originalname, content) => ({ originalname, buffer: Buffer.from(content) });
const compose = (one, extra = {}) => composeReportEmail({ file: one, companyName: 'Sample & Co', sentBy: '<b>Test</b>', ...extra });

test('REPORT EMAIL: goes to the office with the file attached', () => {
  const pdf = file('old-street_Ledger_All_Time.pdf', '%PDF-1.4 sample');
  const email = compose(pdf, { to: 'someone@example.com' });
  assert.equal(email.to, reportRecipient());
  assert.equal(email.subject, 'Sample & Co: old-street Ledger All Time');
  assert.equal(email.attachments[0].content, pdf.buffer);
  assert.equal(email.attachments[0].contentType, 'application/pdf');
  assert.ok(email.html.includes('Sample &amp; Co') && !email.html.includes('<b>'));
});

test('REPORT EMAIL: Excel and CSV are accepted, and a path in the name is dropped', () => {
  assert.equal(compose(file('..\\..\\a/Report.xlsx', [80, 75, 3, 4, 1])).attachments[0].filename, 'Report.xlsx');
  assert.match(compose(file('Report.csv', '\uFEFF"Date","Total"')).attachments[0].contentType, /csv/);
});

test('REPORT EMAIL: anything that is not a report file is refused', () => {
  for (const bad of [undefined, file('run.exe', 'MZ'), file('fake.pdf', '<html>'), file('fake.xlsx', 'text'), file('empty.csv', '')]) {
    assert.throws(() => compose(bad), (err) => err.status === 400);
  }
});
