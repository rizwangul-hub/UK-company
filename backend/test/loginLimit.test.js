import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import '../src/config/env.js';
import { connectTestDatabase } from './helpers/testDatabase.js';
import { login } from '../src/controllers/authController.js';
import LoginAttempt from '../src/models/LoginAttempt.js';
import User from '../src/models/User.js';

const email = 'limit-test@example.com';
const password = `ok-${Date.now()}-password`;
const signIn = async (given, ip = '10.0.0.1', who = email) => {
  const out = { headers: {} };
  const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; }, setHeader(k, v) { out.headers[k] = v; } };
  await login({ body: { email: who, password: given }, headers: { 'x-forwarded-for': `1.2.3.4, ${ip}` } }, res);
  return out;
};

before(async () => {
  await connectTestDatabase();
  await User.deleteMany({ email });
  await User.create({ name: 'Limit', email, password });
});
beforeEach(() => LoginAttempt.deleteMany({}));
after(async () => {
  await User.deleteMany({ email });
  await LoginAttempt.deleteMany({});
  await mongoose.disconnect();
});

test('LIMIT: after five wrong passwords even the right one waits, and other places still work', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await signIn('wrong')).code, 401);
  const blocked = await signIn(password);
  assert.equal(blocked.code, 429);
  assert.match(blocked.body.message, /try again in 15 minutes/);
  assert.equal(blocked.headers['Retry-After'], '900');
  assert.equal((await signIn(password, '10.0.0.2')).code, 200);
});

test('LIMIT: a right password clears the count, and the count ends by itself', async () => {
  for (let i = 0; i < 4; i++) await signIn('wrong');
  assert.equal((await signIn(password, '10.0.0.1', ' LIMIT-test@example.com ')).code, 200);
  for (let i = 0; i < 5; i++) assert.equal((await signIn('wrong')).code, 401);
  assert.equal((await signIn(password)).code, 429);
  await LoginAttempt.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await signIn(password)).code, 200);
});

test('LIMIT: many tries at once are all counted, and guessing from many places is stopped', async () => {
  const together = await Promise.all(Array.from({ length: 12 }, () => signIn('wrong')));
  assert.equal(together.filter((r) => r.code === 401).length, 5);
  await LoginAttempt.deleteMany({});
  for (let i = 0; i < 30; i++) assert.equal((await signIn('wrong', `10.1.0.${i}`)).code, 401);
  assert.equal((await signIn('wrong', '10.2.0.1')).code, 429);
});

test('LIMIT: something that is not text is refused', async () => {
  assert.equal((await signIn({ $ne: '' })).code, 400);
});
