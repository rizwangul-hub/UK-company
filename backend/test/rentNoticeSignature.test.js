import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { sendRentDueNoticeEmail } from '../src/services/emailService.js';
import { composeOfficeRentAlert } from '../src/services/officeRentAlert.js';

// Nothing leaves this computer: the mail server is replaced by one that only keeps the message.
const original = nodemailer.createTransport;
let mail;
nodemailer.createTransport = () => ({ sendMail: async (options) => { mail = options; return { messageId: 'test' }; } });
after(() => { nodemailer.createTransport = original; });

const notice = { tenantName: 'Test Tenant', tenantEmail: 'tenant@example.com', propertyName: 'Sample House', amountDue: 900, dueDate: '2026-12-30', config: { smtpHost: 'smtp.example.com', smtpUser: 'a@example.com', smtpPass: 'x' } };

test('RENT NOTICE: signed by the manager for the landlord company', async () => {
  for (const agentName of ['', 'Test Lettings']) {
    await sendRentDueNoticeEmail({ ...notice, agentName, companyId: 'old-street' });
    assert.match(mail.from, /^"Frank Cole, Old Street Holdings Ltd" </);
    assert.match(mail.text, /Kind regards, Frank Cole Manager, Old Street Holdings Ltd Contact Number: 02079934979 Mobile: 07387434230/);
    assert.doesNotMatch(mail.html, /Kamran|Fahad|FT Accountants/);
  }
  await sendRentDueNoticeEmail({ ...notice, companyId: 'homewards' });
  assert.match(mail.text, /Manager, Homewards Properties Ltd/);
});

test('OFFICE ALERT: is addressed to the manager', () => {
  const row = { companyId: 'old-street', propertyName: 'Sample House', tenantName: 'Test Tenant', dueDate: '2026-12-30', amountDue: 900, status: 'SENT', sentTo: 'tenant@example.com', recipientType: 'TENANT' };
  assert.match(composeOfficeRentAlert([row]).html, /Dear Frank Cole,/);
});
