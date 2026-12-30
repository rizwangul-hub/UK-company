import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeOfficeRentAlert, reminderOutcome } from '../src/services/officeRentAlert.js';

const now = new Date('2026-12-30T09:00:00Z');
const row = { companyId: 'old-street', propertyName: 'Sample House', unitName: 'Flat 2', tenantName: 'Test <Tenant>', dueDate: '2026-12-30T00:00:00Z', amountDue: 1250, status: 'SENT', sentTo: 'agent@example.com', recipientType: 'AGENT', recipientName: 'Test Lettings', problem: '' };

test('OFFICE ALERT: names the property, unit, tenant and who was written to', () => {
  const { subject, html } = composeOfficeRentAlert([row], now);
  assert.equal(subject, 'Rent due today: Sample House (Flat 2), Test <Tenant>, £1,250.00');
  for (const text of ['Sample House', 'Flat 2', 'Test &lt;Tenant&gt;', '30/12/2026', '£1,250.00', 'Sent to the agent, Test Lettings (agent@example.com)']) assert.ok(html.includes(text), text);
});

test('OFFICE ALERT: says clearly when a reminder did not go out', () => {
  const missing = { ...row, status: 'SKIPPED', sentTo: '', recipientType: 'TENANT', problem: 'Tenant has no email address', dueDate: '2026-12-28T00:00:00Z' };
  assert.equal(reminderOutcome(missing), 'NOT SENT: Tenant has no email address. Please follow this up yourself.');
  assert.match(reminderOutcome({ ...row, status: 'FAILED' }), /NOT SENT to the agent .* try again/);
  assert.equal(composeOfficeRentAlert([row, missing], now).subject, 'Rent due: 2 properties, £2,500.00 - 1 reminder NOT sent');
});
