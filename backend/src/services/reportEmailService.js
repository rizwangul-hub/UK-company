import EmailNotificationConfig from '../models/EmailNotificationConfig.js';
import { sendEmail } from './emailService.js';

const DEFAULT_RECIPIENT = 'ftaccountants@hotmail.com';
/** Reports only ever go to the office. The address never comes from the browser. */
export const reportRecipient = () => (process.env.REPORT_EMAIL_TO || '').trim() || DEFAULT_RECIPIENT;

const TYPES = {
  pdf: { mime: 'application/pdf', valid: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', valid: (b) => b.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) },
  csv: { mime: 'text/csv; charset=utf-8', valid: (b) => b.length > 0 && !b.includes(0) },
};

const refuse = (message) => Object.assign(new Error(message), { status: 400 });
const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The email for one report file: { to, subject, html, attachments }. Anything that is not a report file is refused. */
export function composeReportEmail({ file, companyName, sentBy }) {
  const name = String(file?.originalname || '').split(/[\\/]/).pop().replace(/[^\w.\- ]+/g, '_').slice(-120);
  const type = TYPES[name.split('.').pop().toLowerCase()];
  if (!file?.buffer || !type?.valid(file.buffer)) throw refuse('Only a PDF, Excel or CSV report can be emailed.');
  const title = name.replace(/\.\w+$/, '').replace(/_+/g, ' ').trim();
  return {
    to: reportRecipient(),
    subject: `${companyName}: ${title}`,
    html: `<p>Please find the report attached.</p><p>Company: <strong>${escapeHtml(companyName)}</strong><br>Report: ${escapeHtml(title)}<br>Sent by: ${escapeHtml(sentBy || 'the property system')}</p>`,
    attachments: [{ filename: name, content: file.buffer, contentType: type.mime }],
  };
}

/** Sends one report file. This is a person pressing a button, so it does not depend on the automatic alert system. */
export async function emailReportFile(details) {
  const email = composeReportEmail(details);
  const config = (await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' }).lean()) || {};
  const { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, fromEmail } = config;
  const result = await sendEmail({ ...email, config: { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, fromEmail, replyTo: email.to, bcc: '' } });
  if (!result.success) throw new Error(`The email could not be sent. ${result.error}`);
  return { sentTo: email.to, filename: email.attachments[0].filename };
}
