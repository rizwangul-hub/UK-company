import { MANAGER, landlordName } from '../config/emailSignature.js';
import { getCompanyLogoPath } from './reportExportService.js';

/**
 * The look of the rent emails. Built from tables with inline styles, because Outlook, Hotmail and Gmail
 * ignore most modern CSS. Colours are also set with bgcolor so the text stays readable everywhere.
 */

export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
const LOGO_ID = 'company-logo';
const TONES = { // the banner at the top
  due: { back: '#123c4a', soft: '#a7dcd5', badge: '#f5b83d', badgeText: '#3b2a00' },
  sent: { back: '#0b6b57', soft: '#bdeadd', badge: '#ffffff', badgeText: '#0b6b57' },
};
const box = (content, extra = '') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;${extra}">${content}</table>`;

/** A paragraph. `html` is already safe HTML. */
export const paragraph = (html) => `<p style="margin:0 0 16px;${FONT}font-size:16px;line-height:1.6;color:#334155;">${html}</p>`;

/** A titled card of label and value rows, with an optional total. Plain text in, escaped here. */
export const detailCard = (title, rows, total) => {
  const cell = (value, isLast, style) => `<td valign="top" style="padding:12px 18px;${isLast ? '' : 'border-bottom:1px solid #e2e8f0;'}${FONT}font-size:15px;line-height:1.45;${style}">${escapeHtml(value)}</td>`;
  return box(`
    <tr><td colspan="2" bgcolor="#f1f5f9" style="padding:11px 18px;background:#f1f5f9;border-radius:11px 11px 0 0;${FONT}font-size:14px;font-weight:700;color:#123c4a;">${escapeHtml(title)}</td></tr>
    ${rows.map(([label, value], i) => {
    const isLast = i === rows.length - 1 && !total;
    return `<tr>${cell(label, isLast, 'color:#5b6b7f;')}${cell(value, isLast, 'color:#0f172a;font-weight:700;text-align:right;word-break:break-word;')}</tr>`;
  }).join('')}
    ${total ? `<tr>${total.map((value, i) => `<td bgcolor="#e6f5f1" style="padding:14px 18px;background:#e6f5f1;border-radius:${i ? '0 0 11px 0' : '0 0 0 11px'};${FONT}font-size:${i ? 18 : 15}px;font-weight:700;color:#0b6b57;${i ? 'text-align:right;white-space:nowrap;' : ''}">${escapeHtml(value)}</td>`).join('')}</tr>` : ''}`,
  'border:1px solid #dbe3ec;border-radius:12px;margin:0 0 18px;');
};

/** The line that points to the attached file. */
export const attachmentNote = (title, detail) => box(`<tr>
    <td width="58" align="center" style="padding:14px 0 14px 16px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#c0392b" style="padding:9px 8px;background:#c0392b;border-radius:7px;${FONT}font-size:12px;font-weight:700;color:#ffffff;">PDF</td></tr></table></td>
    <td style="padding:14px 18px 14px 14px;${FONT}font-size:15px;line-height:1.45;color:#0f172a;"><strong>${escapeHtml(title)}</strong><br><span style="font-size:14px;color:#5b6b7f;">${escapeHtml(detail)}</span></td>
  </tr>`, 'background:#fbfcfe;border:1px solid #dbe3ec;border-radius:12px;margin:0 0 22px;');

/** A button that starts an email to the given address. */
export const replyButton = (label, to, subject) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;"><tr><td bgcolor="#0f7f70" style="background:#0f7f70;border-radius:10px;">
    <a href="mailto:${encodeURIComponent(to).replace('%40', '@')}?subject=${encodeURIComponent(subject)}" style="display:inline-block;padding:13px 26px;${FONT}font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;

/** The manager's name and numbers, at the end of an email to a tenant or an agent. */
export const signature = (companyId) => {
  const phone = (label, number) => `${label}: <a href="tel:${number}" style="color:#0f7f70;font-weight:700;text-decoration:none;">${number}</a>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:20px 0 0;border-top:1px solid #e2e8f0;${FONT}font-size:15px;line-height:1.6;color:#334155;">
    Kind regards,<br><strong style="font-size:17px;color:#0f172a;">${MANAGER.name}</strong><br>${MANAGER.title}, ${escapeHtml(landlordName(companyId))}<br>
    ${phone('Contact Number', MANAGER.phone)}<br>${phone('Mobile', MANAGER.mobile)}</td></tr></table>`;
};

/** The whole email. `body` is safe HTML made with the parts above; the rest is plain text. */
export const emailPage = ({ companyId, tone = 'due', badge, title, amountLabel, amount, body, summary, footer }) => {
  const c = TONES[tone];
  const landlord = escapeHtml(landlordName(companyId));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#e9eef3;">
<div style="display:none;max-height:0;overflow:hidden;font-size:1px;color:#e9eef3;">${escapeHtml(summary)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#e9eef3" style="background:#e9eef3;"><tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:600px;background:#ffffff;border-radius:18px;border-collapse:separate;overflow:hidden;">
  <tr><td style="padding:16px 28px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="padding-right:14px;"><img src="cid:${LOGO_ID}" width="80" height="60" alt="" style="display:block;border:0;"></td>
    <td style="${FONT}font-size:17px;font-weight:700;color:#123c4a;">${landlord}</td></tr></table></td></tr>
  <tr><td bgcolor="${c.back}" style="background:${c.back};padding:30px 28px 32px;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.badge}" style="background:${c.badge};border-radius:20px;padding:5px 14px;${FONT}font-size:13px;font-weight:700;color:${c.badgeText};">${escapeHtml(badge)}</td></tr></table>
    <h1 style="margin:16px 0 0;${FONT}font-size:24px;line-height:1.3;font-weight:700;color:#ffffff;">${escapeHtml(title)}</h1>
    <p style="margin:18px 0 0;${FONT}font-size:15px;line-height:1.4;color:${c.soft};">${escapeHtml(amountLabel)}</p>
    <p style="margin:2px 0 0;${FONT}font-size:42px;line-height:1.15;font-weight:700;color:#ffffff;">${escapeHtml(amount)}</p>
  </td></tr>
  <tr><td style="padding:28px 28px 30px;">${body}</td></tr>
  <tr><td bgcolor="#f8fafc" align="center" style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;${FONT}font-size:13px;line-height:1.5;color:#64748b;">${escapeHtml(footer)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
};

/** The logo shown at the top. It travels inside the email, so it appears without "download pictures". */
export const logoImage = (companyId) => ({ filename: 'logo.png', path: getCompanyLogoPath(companyId), cid: LOGO_ID, contentDisposition: 'inline' });
