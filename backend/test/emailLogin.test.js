import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTransporter, serverEmailLogin } from '../src/services/emailService.js';

const KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'EMAIL_USER', 'EMAIL_PASS'];
const before = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const setEnv = (values) => KEYS.forEach((key) => (values[key] === undefined ? delete process.env[key] : (process.env[key] = values[key])));
beforeEach(() => setEnv({}));
after(() => setEnv(before));

const saved = { smtpHost: 'smtp.example.com', smtpPort: 587, smtpUser: 'saved@example.com', smtpPass: 'saved-pass' };

test('EMAIL LOGIN: the server .env comes before the one saved in Settings', () => {
  setEnv({ SMTP_USER: 'office@gmail.com', SMTP_PASS: 'abcd efgh ijkl mnop' });
  const { host, port, secure, auth } = createTransporter(saved).options;
  assert.deepEqual([host, port, secure], ['smtp.gmail.com', 465, true]);
  assert.deepEqual(auth, { user: 'office@gmail.com', pass: 'abcdefghijklmnop' });
  assert.equal(serverEmailLogin().fromEmail, 'office@gmail.com');
});

test('EMAIL LOGIN: Settings are used when .env has no complete login', () => {
  setEnv({ SMTP_USER: 'office@gmail.com' });
  const { host, auth } = createTransporter(saved).options;
  assert.deepEqual([host, auth.user, auth.pass], ['smtp.example.com', 'saved@example.com', 'saved-pass']);
  assert.equal(createTransporter({}), null);
});
