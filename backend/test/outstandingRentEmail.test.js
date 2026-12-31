import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
const { connectTestDatabase } = await import('./helpers/testDatabase.js');
const { default: Agent } = await import('../src/models/Agent.js');
const { default: Property } = await import('../src/models/Property.js');
const { default: Unit } = await import('../src/models/Unit.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: TenancyAgreement } = await import('../src/models/TenancyAgreement.js');
const { default: EmailNotificationConfig } = await import('../src/models/EmailNotificationConfig.js');
const { previewOutstanding, sendOutstanding } = await import('../src/services/outstandingRentEmail.js');

const companyId = 'old-street';
const now = new Date('2026-12-20T09:00:00Z');
let property;
let units;
let leases;
let config;
const outbox = [];
const words = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' '); // what the reader sees
const send = async (mail) => { outbox.push(mail); return { success: true, messageId: 'x' }; };
const preview = (unit) => previewOutstanding({ companyId, propertyId: String(property._id), unitId: String(unit._id), now });

const clean = async () => {
  const ids = await Property.distinct('_id', { name: /^ORE / });
  await Promise.all([TenancyAgreement.deleteMany({ propertyId: { $in: ids } }), Unit.deleteMany({ propertyId: { $in: ids } }),
    Property.deleteMany({ name: /^ORE / }), Tenant.deleteMany({ fullName: /^ORE / }), Agent.deleteMany({ fullName: /^ORE / })]);
};

before(async () => {
  await connectTestDatabase();
  await clean();
  config = await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' }).lean();
  await EmailNotificationConfig.deleteMany({ companyId: 'GLOBAL' });
  property = await Property.create({ companyId, name: 'ORE House', addressLine1: '1 Test Road', city: 'London', postcode: 'E1 1AA' });
  units = await Unit.create(['Flat 1', 'Flat 2', 'Flat 3'].map((unitName) => ({ companyId, propertyId: property._id, unitName })), { ordered: true });
  const agent = await Agent.create({ companyId, fullName: 'ORE Lettings', email: 'agent@example.com', phone: '1' });
  const tenants = await Tenant.create([['A', 'a@example.com'], ['B', 'b@example.com'], ['C', '']].map(([n, email]) => ({ companyId, fullName: `ORE <${n}>`, email, phone: '1' })), { ordered: true });
  leases = await TenancyAgreement.create(tenants.map((tenant, i) => ({
    companyId, tenantId: tenant._id, propertyId: property._id, unitId: units[i]._id, startDate: '2026-01-01', endDate: '2027-01-01', status: 'ACTIVE', agreementRef: `ORE-${i}`,
    rentAmount: 1000, rentDueDay: 1, accountStartDate: '2026-11-01', openingBalance: i === 0 ? 200 : 0, ...(i === 1 ? { agentId: agent._id, managedBy: 'AGENT', agentCommission: 50 } : {}),
  })), { ordered: true });
});
after(async () => {
  await clean();
  await EmailNotificationConfig.deleteMany({ companyId: 'GLOBAL' });
  if (config) await EmailNotificationConfig.collection.insertOne(config);
  await mongoose.disconnect();
});

test('the preview shows only this unit, with the months owed, and sends nothing', async () => {
  const { items, replyTo } = await preview(units[0]);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].amount, items[0].recipient.type, items[0].recipient.email, items[0].lastSent], [2200, 'TENANT', 'a@example.com', null]);
  assert.deepEqual(items[0].lines, [{ label: 'Balance from before', amount: 200 }, { label: 'Rent for November 2026', amount: 1000 }, { label: 'Rent for December 2026', amount: 1000 }]);
  assert.match(replyTo, /@/);
  assert.equal(items[0].account, undefined, 'the rent account itself stays on the server');
  assert.equal(outbox.length, 0);
});

test('the tenant is emailed, replies go to the office, and the office is told', async () => {
  const result = await sendOutstanding({ companyId, leaseId: String(leases[0]._id), amount: 2200, now, send });
  assert.deepEqual([result.sentTo, result.officeAlertSent], ['a@example.com', true]);
  const [mail, alert] = outbox.splice(0);
  assert.deepEqual([mail.to, mail.config.replyTo, mail.config.bcc, mail.subject], ['a@example.com', result.replyTo, '', 'Outstanding rent: £2,200.00 for ORE House (Flat 1)']);
  assert.ok(mail.html.includes('ORE &lt;A&gt;') && !mail.html.includes('ORE <A>'));
  assert.equal(alert.to, result.replyTo);
  for (const { attachments } of [mail, alert]) {
    assert.deepEqual([attachments.length, attachments[0].filename, attachments[0].contentType], [2, 'Statement_ORE_House_Flat_1_2026-12-20.pdf', 'application/pdf']);
    assert.equal(attachments[0].content.subarray(0, 5).toString(), '%PDF-');
    assert.ok(attachments[1].contentDisposition === 'inline' && fs.existsSync(attachments[1].path), 'the logo is inside the email');
  }
  assert.match(alert.html, /£2,200\.00.*a@example\.com/s);
  assert.equal((await preview(units[0])).items[0].lastSent.to, 'a@example.com');
});

test('an agent-managed letting writes to the agent only, for the rent after the fee', async () => {
  await sendOutstanding({ companyId, leaseId: String(leases[1]._id), amount: 1900, now, send });
  const mails = outbox.splice(0);
  assert.equal(mails[0].to, 'agent@example.com');
  assert.match(words(mails[0].html), /Dear ORE Lettings.*let to ORE &lt;B&gt;.*after your agreed fee/);
  assert.ok(!mails.some((mail) => mail.to === 'b@example.com'));
});

test('a sample is the same email, to the office only, and is not recorded as a reminder', async () => {
  const before = (await preview(units[1])).items[0].lastSent;
  const result = await sendOutstanding({ companyId, leaseId: String(leases[1]._id), amount: 1900, sample: true, now, send });
  const mails = outbox.splice(0);
  assert.deepEqual(mails.map((mail) => mail.to), [result.sentTo]);
  assert.ok(!/example\.com/.test(result.sentTo));
  assert.match(mails[0].subject, /^SAMPLE: Outstanding rent/);
  assert.match(words(mails[0].html), /Dear ORE Lettings/);
  assert.equal(mails[0].attachments[0].contentType, 'application/pdf');
  assert.ok(!/undefined|null|NaN/.test(mails[0].html));
  assert.deepEqual((await preview(units[1])).items[0].lastSent, before);
  // Works before the tenant has an address, so it can be looked at first.
  await sendOutstanding({ companyId, leaseId: String(leases[2]._id), amount: 2000, sample: true, now, send });
  assert.equal(outbox.splice(0).length, 1);
});

test('nothing is sent when the amount changed, there is no address, the company is another one or the mail server refuses', async () => {
  const lease = (i, amount, extra = {}) => sendOutstanding({ companyId, leaseId: String(leases[i]._id), amount, now, send, ...extra });
  await assert.rejects(lease(0, 100), /now £2,200\.00/);
  await assert.rejects(lease(2, 2000), /Tenant has no email address/);
  await assert.rejects(lease(0, 2200, { companyId: 'mile-end-road' }), /Nothing is outstanding/);
  assert.equal(outbox.length, 0);
  let tries = 0;
  await assert.rejects(lease(0, 2200, { send: async () => { tries += 1; return { success: false, error: 'refused' }; } }), /could not be sent\. refused/);
  assert.equal(tries, 1);
});
