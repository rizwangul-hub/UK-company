import crypto from 'crypto';
import LoginAttempt from '../models/LoginAttempt.js';
import User from '../models/User.js';
import { sendEmail, serverEmailLogin } from './emailService.js';

const MAX_DEVICES = 20;
// A stranger can make sign-ins fail with any email address, so these alerts are limited.
const FAILED_ALERTS_PER_WINDOW = 5;
const WINDOW_MS = 15 * 60 * 1000;

/** Alerts go to LOGIN_ALERT_EMAIL, or else to the address the system sends its emails from. */
const alertAddress = () => (process.env.LOGIN_ALERT_EMAIL || '').trim() || serverEmailLogin()?.smtpUser || '';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const describeBrowser = (agent = '') => {
  const find = (list) => list.find(([, pattern]) => pattern.test(agent))?.[0];
  const browser = find([['Edge', /Edg/], ['Opera', /OPR\//], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]);
  const system = find([['Android', /Android/], ['iPhone or iPad', /iPhone|iPad/], ['Windows', /Windows/], ['Mac', /Mac OS/], ['Linux', /Linux/]]);
  return `${browser || 'Unknown browser'} on ${system || 'unknown device'}`;
};

const send = async (subject, opening, rows, advice) => {
  const to = alertAddress();
  if (!to) return console.warn('[Login alert] No email address is set, so no alert was sent.');
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'full', timeStyle: 'short' });
  const cells = [...rows, ['Time (UK)', when]]
    .map(([label, value]) => `<tr><td style="padding:4px 16px 4px 0;color:#475569;">${label}</td><td style="padding:4px 0;"><strong>${escapeHtml(value)}</strong></td></tr>`)
    .join('');
  const result = await sendEmail({
    to,
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a;"><p>${opening}</p><table style="border-collapse:collapse;">${cells}</table><p>${advice}</p></div>`,
    config: { fromName: 'PIXX Property security', replyTo: to, bcc: '' },
  });
  if (!result.success) console.error('[Login alert] Email was not sent:', result.error);
};

/** Alerts never delay or stop a sign-in. */
const inBackground = (work) => work.catch((error) => console.error('[Login alert]', error.message));

/** Called once in each 15 minutes for an account and place that has too many failed sign-ins. */
export const alertFailedLogins = (email, req, ip) => inBackground((async () => {
  const now = new Date();
  const running = { $gt: ['$expiresAt', now] };
  const sent = await LoginAttempt.collection.findOneAndUpdate(
    { _id: 'failed-login-alerts' },
    [{ $set: {
      count: { $cond: [running, { $add: ['$count', 1] }, 1] },
      expiresAt: { $cond: [running, '$expiresAt', new Date(now.getTime() + WINDOW_MS)] },
    } }],
    { upsert: true, returnDocument: 'after' }
  );
  if (sent.count > FAILED_ALERTS_PER_WINDOW) return;
  await send(
    'Security alert: too many failed sign-ins',
    'Someone entered a wrong password too many times. Sign-in is paused for them for up to 15 minutes.',
    [['Account tried', email.slice(0, 200)], ['Internet address', ip], ['Browser', describeBrowser(req.headers['user-agent'])]],
    'If this was not you or your staff, use a new long password for this account.'
  );
})());

/**
 * Remembers each browser an account signs in from, and sends an alert for one not seen before.
 * The browser sends its own number; when there is none (Central Portal), its name is used if allowed.
 */
export const alertNewDevice = (user, req, ip, { nameIsEnough = false } = {}) => inBackground((async () => {
  const agent = String(req.headers['user-agent'] || '');
  const given = /^[\w-]{16,64}$/.test(req.body?.deviceId || '') ? `device|${req.body.deviceId}` : nameIsEnough && `browser|${agent}`;
  if (given) {
    const id = crypto.createHash('sha256').update(given).digest('hex');
    const now = new Date();
    const known = await User.updateOne({ _id: user._id, 'knownDevices.id': id }, { $set: { 'knownDevices.$.lastUsedAt': now } });
    if (known.matchedCount) return;
    await User.updateOne({ _id: user._id }, { $push: { knownDevices: { $each: [{ id, lastUsedAt: now }], $sort: { lastUsedAt: 1 }, $slice: -MAX_DEVICES } } });
  }
  await send(
    'Security alert: sign-in from a new device',
    'An account signed in from a browser that has not been used before.',
    [['Account', `${user.name} (${user.email})`], ['Internet address', ip], ['Browser', describeBrowser(agent)]],
    'If this was you or your staff, there is nothing to do. If not, change the password of this account now.'
  );
})());
