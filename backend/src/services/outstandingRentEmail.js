import mongoose from 'mongoose';
import Agent from '../models/Agent.js';
import EmailNotificationConfig from '../models/EmailNotificationConfig.js';
import Tenant from '../models/Tenant.js';
import Unit from '../models/Unit.js';
import { MANAGER, landlordName, senderName } from '../config/emailSignature.js';
import { attachmentNote, detailCard, emailPage, escapeHtml, logoImage, paragraph, replyButton, signature } from './emailLayout.js';
import { sendEmail } from './emailService.js';
import { round2 } from './ledgerService.js';
import { billsUntil } from './monthlyReportService.js';
import { buildLeaseLedger, loadRentAccounts, runRentAccounts } from './rentAccountService.js';
import { getCompanyLogoPath } from './reportExportService.js';
import { reminderRecipient } from './rentReminderRecipient.js';
import { rentLedgerPdf } from './tenantStatementService.js';

/**
 * The reminder sent by hand from the Rent Summary: it asks the tenant, or the agent who manages the
 * letting, for everything still owed today, with the statement of that lease attached, and tells the office.
 * A person presses the button, so it does not depend on the automatic alert system.
 */

const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const refuse = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const money = (value) => Number(value).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' });
const ukDate = (value) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC' });
const monthName = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const placeOf = ({ propertyName, unitName }) => (unitName && unitName !== propertyName ? `${propertyName} (${unitName})` : propertyName);

/** What the amount is made of: the unpaid months, and any older debt. Empty when they do not add up to it. */
export const owedLines = (account, amount, now) => {
  const months = billsUntil(account, now).filter((bill) => bill.left > 0).map((bill) => ({ label: `Rent for ${monthName(bill.month)}`, amount: bill.left }));
  const earlier = round2(amount - months.reduce((total, line) => total + line.amount, 0));
  if (earlier < 0) return [];
  return earlier > 0 ? [{ label: 'Balance from before', amount: earlier }, ...months] : months;
};

/** The months that make up the amount, with the total under them. */
const owedCard = (item) => (item.lines.length
  ? detailCard('What is outstanding', item.lines.map((line) => [line.label, money(line.amount)]), ['Total to pay', money(item.amount)]) : '');

export const composeReminder = (item, { companyId, replyTo, now }) => {
  const place = placeOf(item);
  const agent = item.recipient.type === 'AGENT';
  const subject = `Outstanding rent: ${money(item.amount)} for ${place}`;
  return {
    subject,
    html: emailPage({
      companyId,
      badge: 'Rent reminder',
      title: place,
      amountLabel: `Total outstanding on ${ukDate(now)}`,
      amount: money(item.amount),
      summary: `${money(item.amount)} is outstanding for ${place}. The statement of account is attached.`,
      footer: agent ? `You receive this email because you manage ${place} for us.` : `You receive this email because you rent ${place} from us.`,
      body: `
    ${paragraph(`Dear <strong style="color:#0f172a;">${escapeHtml(agent ? item.recipient.name : item.tenantName)}</strong>,`)}
    ${paragraph(agent
    ? `This is a reminder that rent is outstanding for <strong>${escapeHtml(place)}</strong>, let to <strong>${escapeHtml(item.tenantName)}</strong>. Please collect it and send it to us. The amount is after your agreed fee.`
    : `This is a reminder that rent is outstanding for your tenancy at <strong>${escapeHtml(place)}</strong>. Please pay it as soon as possible.`)}
    ${owedCard(item)}
    ${detailCard('Tenancy', [['Property', place], ['Tenant', item.tenantName], ['Date of this reminder', ukDate(now)]])}
    ${attachmentNote(agent ? 'The statement of account is attached' : 'Your statement of account is attached', 'It shows the rent due, every payment received and the balance.')}
    ${paragraph(`Already paid, or have a question? Reply to this email or write to <strong>${escapeHtml(replyTo)}</strong>.`)}
    ${replyButton('Reply to us', replyTo, `Re: ${subject}`)}
    ${signature(companyId)}`,
    }),
  };
};

export const composeOfficeNote = (item, { companyId, replyTo, now }) => {
  const who = item.recipient.type === 'AGENT' ? 'agent' : 'tenant';
  const place = placeOf(item);
  return {
    subject: `Rent reminder sent: ${place}, ${item.tenantName}, ${money(item.amount)}`,
    html: emailPage({
      companyId,
      tone: 'sent',
      badge: `Reminder sent to the ${who}`,
      title: place,
      amountLabel: `Total outstanding on ${ukDate(now)}`,
      amount: money(item.amount),
      summary: `The ${who} ${item.recipient.name} was asked for ${money(item.amount)}.`,
      footer: 'Sent by the property system when a person pressed Send email.',
      body: `
    ${paragraph(`Dear <strong style="color:#0f172a;">${MANAGER.name}</strong>,`)}
    ${paragraph('A reminder for outstanding rent was sent from the property system.')}
    ${detailCard('Who was emailed', [[who === 'agent' ? 'Agent' : 'Tenant', item.recipient.name], ['Email address', item.recipient.email], ['Date', ukDate(now)]])}
    ${detailCard('Tenancy', [['Company', landlordName(companyId)], ['Property', place], ['Tenant', item.tenantName]])}
    ${owedCard(item)}
    ${attachmentNote('The statement they received is attached', 'It shows the rent due, every payment received and the balance.')}
    ${paragraph(`If they reply, the answer will come to <strong>${escapeHtml(replyTo)}</strong>.`)}`,
    }),
  };
};

const loadConfig = async () => {
  const config = (await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' }).lean()) || {};
  return { config, replyTo: config.rentDueReplyTo || process.env.RENT_DUE_REPLY_TO || 'ftaccountants@hotmail.com' };
};

/** The statement of this one lease as a PDF. It ends on the amount the email asks for. */
const statementFile = async ({ account, tenantName, propertyName, unitName, amount }, companyId, now) => {
  const ledger = buildLeaseLedger(account, tenantName, now);
  if (ledger.closingBalance !== amount) throw refuse('The statement does not agree with the outstanding amount, so no email was sent.', 409);
  const name = [propertyName, unitName !== propertyName && unitName].filter(Boolean).join(' ').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return {
    filename: `Statement_${name || 'rent'}_${now.toISOString().slice(0, 10)}.pdf`,
    content: await rentLedgerPdf(ledger, { companyLegalName: landlordName(companyId), logoPath: getCompanyLogoPath(companyId) }),
    contentType: 'application/pdf',
  };
};

/** Every lease that `keep` accepts and that owes rent now: how much, for what, and who would be written to. */
const owingLeases = async (companyId, keep, now, history = []) => {
  const [{ accounts }, agents] = await Promise.all([loadRentAccounts(companyId, now), Agent.find({ companyId, isArchived: false }).lean()]);
  const owing = accounts
    .filter((account) => account.lease && new Date(account.lease.accountStartDate || account.lease.startDate) <= now && keep(account))
    .map((account) => ({ account, amount: runRentAccounts([account], { periodEnd: now }).closingBalance }))
    .filter(({ amount }) => amount > 0);
  const tenants = await Tenant.find({ companyId, _id: { $in: owing.map(({ account }) => account.tenantId).filter(Boolean) } }).select('fullName email').lean();
  return owing.map(({ account, amount }) => {
    const tenant = tenants.find((t) => idOf(t) === account.tenantId);
    const last = history.find((sent) => sent.status === 'SENT' && idOf(sent.agreementId) === idOf(account.lease));
    return {
      account,
      leaseId: idOf(account.lease),
      tenantName: tenant?.fullName || 'Tenant',
      propertyName: account.property?.name || 'Property',
      unitName: account.unit?.unitName || '',
      amount,
      lines: owedLines(account, amount, now),
      recipient: reminderRecipient({ lease: account.lease, tenant, propertyId: account.property, companyId, agents }),
      lastSent: last ? { at: last.sentAt, to: last.sentTo } : null,
    };
  });
};

/** What would be sent for one line of the Rent Summary. Sends nothing. */
export const previewOutstanding = async ({ companyId, propertyId, unitId, now = new Date() }) => {
  if (!mongoose.isValidObjectId(propertyId) || !propertyId) throw refuse('Choose a property.');
  const [{ config, replyTo }, unitCount] = await Promise.all([loadConfig(), Unit.countDocuments({ companyId, propertyId, isActive: { $ne: false } })]);
  const here = (account) => idOf(account.property) === String(propertyId) && (unitCount <= 1 || idOf(account.unit) === String(unitId || ''));
  const items = await owingLeases(companyId, here, now, config.rentDueSentHistory);
  return { replyTo, items: items.map(({ account, ...item }) => item) };
};

/**
 * Send one lease's reminder, then tell the office. `amount` is what the person saw, so a changed balance is never sent unseen.
 * With `sample` the same email goes to the office only: the tenant and the agent get nothing and no reminder is recorded.
 */
export const sendOutstanding = async ({ companyId, leaseId, amount, sample = false, now = new Date(), send = sendEmail }) => {
  const [item] = await owingLeases(companyId, (account) => idOf(account.lease) === String(leaseId), now);
  if (!item) throw refuse('Nothing is outstanding on this lease now, so no email was sent.');
  if (item.amount !== Number(amount)) throw refuse(`The outstanding amount is now ${money(item.amount)}, so no email was sent. Please open this window again.`, 409);
  const { type, email, problem } = item.recipient;
  if (!email && !sample) throw refuse(`${problem}. Please add it first, then send the reminder.`);

  const { config, replyTo } = await loadConfig();
  const { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, fromEmail } = config;
  const login = { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, fromEmail, replyTo, bcc: '' };
  const details = { companyId, replyTo, now };
  const attachments = [await statementFile(item, companyId, now), logoImage(companyId)];
  const reminder = { ...composeReminder(item, details), attachments, config: { ...login, fromName: senderName(companyId) } };
  if (sample) {
    const sent = await send({ ...reminder, to: replyTo, subject: `SAMPLE: ${reminder.subject}` });
    if (!sent.success) throw refuse(`The sample could not be sent. ${sent.error}`, 502);
    return { sample: true, sentTo: replyTo };
  }
  const sent = await send({ ...reminder, to: email });
  if (!sent.success) throw refuse(`The email could not be sent. ${sent.error}`, 502);

  const record = {
    agreementId: leaseId, tenantName: item.tenantName, recipientType: type, propertyName: item.propertyName, amountDue: item.amount,
    billingMonth: now.toISOString().slice(0, 7), sentTo: email, replyTo, sentAt: now, status: 'SENT',
  };
  const [office] = await Promise.all([
    send({ to: replyTo, ...composeOfficeNote(item, details), attachments, config: { ...login, fromName: 'Property System Alerts' } }),
    // The email has gone, so a record that cannot be saved must not look like a failed email.
    EmailNotificationConfig.updateOne({ companyId: 'GLOBAL' }, { $push: { rentDueSentHistory: { $each: [record], $position: 0, $slice: 100 } } }, { upsert: true })
      .catch((error) => console.error('[OutstandingRentEmail] History not saved:', error.message)),
  ]);
  return { sentTo: email, recipientType: type, replyTo, officeAlertSent: office.success };
};
