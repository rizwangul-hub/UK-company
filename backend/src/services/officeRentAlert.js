import { getCompanyById } from '../config/companies.js';
import { MANAGER } from '../config/emailSignature.js';
import { sendEmail } from './emailService.js';

/**
 * The alert the office gets when rent falls due: which property, unit and tenant,
 * and whether the reminder went to the agent or the tenant.
 */

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (value) => Number(value || 0).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' });
const ukDate = (value) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC' });
const place = (row) => (row.unitName && row.unitName !== row.propertyName ? `${row.propertyName} (${row.unitName})` : row.propertyName);
const who = (row) => (row.recipientType === 'AGENT' ? 'agent' : 'tenant');

/** What happened to the reminder of one rent bill, in words. */
export const reminderOutcome = (row) =>
  row.status === 'SENT' ? `Sent to the ${who(row)}${row.recipientName ? `, ${row.recipientName}` : ''} (${row.sentTo})`
    : row.status === 'FAILED' ? `NOT SENT to the ${who(row)} (${row.sentTo}): the email failed. The system will try again.`
      : `NOT SENT: ${row.problem}. Please follow this up yourself.`;

export function composeOfficeRentAlert(rows, now = new Date()) {
  const today = ukDate(now);
  const when = rows.every((row) => ukDate(row.dueDate) === today) ? 'Rent due today' : 'Rent due';
  const notSent = rows.filter((row) => row.status !== 'SENT').length;
  const subject = (rows.length === 1
    ? `${when}: ${place(rows[0])}, ${rows[0].tenantName}, ${money(rows[0].amountDue)}`
    : `${when}: ${rows.length} properties, ${money(rows.reduce((sum, row) => sum + row.amountDue, 0))}`)
    + (notSent ? ` - ${notSent} reminder${notSent === 1 ? '' : 's'} NOT sent` : '');

  const line = (label, value) => `<tr><td style="padding:4px 16px 4px 0;color:#475569;">${label}</td><td style="padding:4px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`;
  const card = (row) => `
    <div style="border:1px solid #cbd5e1;border-left:5px solid ${row.status === 'SENT' ? '#087f73' : '#be123c'};border-radius:8px;padding:12px 16px;margin:0 0 14px;">
      <table style="border-collapse:collapse;font-size:14px;">
        ${line('Company', getCompanyById(row.companyId)?.name || row.companyId)}
        ${line('Property', row.propertyName)}
        ${row.unitName ? line('Unit', row.unitName) : ''}
        ${line('Tenant', row.tenantName)}
        ${line('Rent due date', ukDate(row.dueDate))}
        ${line('Amount due', money(row.amountDue))}
        ${line('Reminder', reminderOutcome(row))}
      </table>
    </div>`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#0f172a;max-width:640px;">
    <p>Dear ${MANAGER.name},</p>
    <p>${rows.length === 1 ? 'The rent below has reached its due date and is not yet paid.' : `The ${rows.length} rents below have reached their due date and are not yet paid.`} This is what the system has done:</p>
    ${rows.map(card).join('')}
    <p style="font-size:12px;color:#475569;">Automatic alert from the property system, ${today}.</p>
  </div>`;
  return { subject, html };
}

export const sendOfficeRentAlert = ({ rows, to, config = {}, now }) =>
  sendEmail({ to, ...composeOfficeRentAlert(rows, now), config: { ...config, fromName: 'Property System Alerts', replyTo: to, bcc: '' } });
