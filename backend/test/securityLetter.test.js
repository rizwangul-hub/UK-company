import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';

process.env.NODE_ENV = 'test';
Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'testcloud', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' });
Object.assign(process.env, { SMTP_USER: 'office@example.com', SMTP_PASS: 'x', SMTP_HOST: 'smtp.example.com' });
delete process.env.LOGIN_ALERT_EMAIL;
delete process.env.BANK_DETAILS_KEY;

const { connectTestDatabase } = await import('./helpers/testDatabase.js');
const { default: app } = await import('../src/server.js');
const { default: cloudinary } = await import('../src/config/cloudinary.js');
const { lockSavedBankDetails } = await import('../src/services/bankDetails.js');
const model = (name) => mongoose.model(name);

const email = 'security-letter@example.com';
const password = `ok-${Date.now()}-password`;
const realFetch = globalThis.fetch;
const mails = [];
let server;
let base;
let user;

const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const isForm = body instanceof FormData;
  const res = await realFetch(base + path, {
    method,
    headers: { 'X-Requested-With': 'XMLHttpRequest', ...(body && !isForm && { 'Content-Type': 'application/json' }), ...headers },
    body: isForm ? body : body && JSON.stringify(body),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let json;
  try { json = JSON.parse(bytes); } catch { /* a file */ }
  return { status: res.status, headers: res.headers, bytes, json };
};
const signIn = (extra = {}, headers = {}) => call('/api/auth/login', { method: 'POST', body: { email, password, deviceId: 'a'.repeat(32), ...extra }, headers });
const auth = (token, company = 'old-street') => ({ Authorization: `Bearer ${token}`, 'x-company-id': company });
const settle = () => new Promise((resolve) => { setTimeout(resolve, 250); });

before(async () => {
  await connectTestDatabase();
  mock.method(nodemailer, 'createTransport', () => ({ sendMail: async (mail) => { mails.push(mail); return { messageId: '1' }; } }));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => {
  await model('User').deleteMany({ email });
  await model('LoginAttempt').deleteMany({});
  user = await model('User').create({ name: 'Sec <b>', email, password });
  mails.length = 0;
});
after(async () => {
  mock.restoreAll();
  await Promise.all([model('User').deleteMany({ email }), model('LoginAttempt').deleteMany({}),
    model('Account').deleteMany({ name: /^SEC / }), model('ServiceChargePayee').deleteMany({ name: /^SEC / }), model('TenantDocument').deleteMany({ documentName: 'SEC' }), model('Tenant').deleteMany({ fullName: 'SEC Tenant' })]);
  server.close();
  await mongoose.disconnect();
});

test('COOKIE: one site gives a protected cookie and no token; two sites or a frame give a token', async () => {
  const same = await signIn({}, { 'Sec-Fetch-Site': 'same-site' });
  assert.equal(same.status, 200);
  assert.equal(same.json.data.token, undefined);
  const set = same.headers.get('set-cookie');
  assert.match(set, /^pixx_session=.+; Path=\/api; Expires=.+; HttpOnly; SameSite=Lax$/); // "Secure" is added on every host but this computer
  const cookie = { Cookie: set.split(';')[0] };
  assert.equal((await call('/api/auth/me', { headers: cookie })).status, 200);
  assert.equal((await call('/api/auth/me', { headers: { ...cookie, 'X-Requested-With': '' } })).status, 401, 'a request another website could make');

  for (const other of [await signIn({}, { 'Sec-Fetch-Site': 'cross-site' }), await signIn(), await signIn({ framed: true }, { 'Sec-Fetch-Site': 'same-site' })]) {
    assert.equal(other.headers.get('set-cookie'), null);
    assert.equal((await call('/api/auth/me', { headers: auth(other.json.data.token) })).status, 200);
    assert.equal((await call(`/api/auth/me?token=${other.json.data.token}`)).status, 401, 'never in an address');
  }
  assert.match((await call('/api/auth/logout', { method: 'POST', headers: cookie })).headers.get('set-cookie'), /^pixx_session=; .*1970/);
});

test('ALERTS: a new browser is reported once, a known one is not, and names cannot add HTML', async () => {
  await signIn(); await settle();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'office@example.com');
  assert.equal(mails[0].bcc, undefined);
  assert.match(mails[0].subject, /new device/);
  assert.ok(mails[0].html.includes(email) && !mails[0].html.includes('<b>'));
  await signIn(); await settle();
  assert.equal(mails.length, 1);
  await signIn({ deviceId: 'b'.repeat(32) }); await signIn({ deviceId: undefined }); await settle();
  assert.equal(mails.length, 3);
  const me = await call('/api/auth/me', { headers: auth((await signIn()).json.data.token) });
  assert.ok(!JSON.stringify(me.json).includes('knownDevices'));
});

test('ALERTS: too many wrong passwords send one email, and a flood of them is limited', async () => {
  for (let i = 0; i < 9; i++) await signIn({ password: 'wrong' });
  await settle();
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /failed sign-ins/);
  process.env.LOGIN_ALERT_EMAIL = 'alerts@example.com';
  for (let n = 0; n < 8; n++) for (let i = 0; i < 6; i++) await signIn({ email: `no${n}@example.com`, password: 'wrong' });
  await settle();
  assert.equal(mails.length, 5);
  assert.equal(mails[4].to, 'alerts@example.com');
  delete process.env.LOGIN_ALERT_EMAIL;
});

test('BANK: details are locked in the database and shown normally everywhere', async () => {
  const Account = model('Account');
  const Payee = model('ServiceChargePayee');
  await Account.deleteMany({ name: /^SEC / });
  const headers = auth((await signIn()).json.data.token);
  const raw = (M, id) => M.collection.findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const old = await Account.create({ companyId: 'old-street', name: 'SEC Old', openingBalance: 0, currentBalance: 0, sortCode: ' 11-22-33', accountNumber: '11223344' });
  assert.equal((await raw(Account, old._id)).accountNumber, '11223344', 'without a key nothing changes');

  process.env.BANK_DETAILS_KEY = 'k'.repeat(40);
  const made = await call('/api/accounts', { method: 'POST', headers, body: { name: 'SEC New', accountType: 'BANK', openingBalance: 5, sortCode: '20-00-01', accountNumber: '87654321' } });
  assert.equal(made.json.data.accountNumber, '87654321');
  assert.equal(made.json.data.id, undefined);
  const id = made.json.data._id;
  const saved = await raw(Account, id);
  assert.ok(saved.accountNumber.startsWith('locked:v1:') && saved.sortCode.startsWith('locked:v1:'));
  assert.equal(saved.iban, '');
  assert.equal((await call(`/api/accounts/${id}`, { headers })).json.data.sortCode, '20-00-01');
  const changed = await call(`/api/accounts/${id}`, { method: 'PUT', headers, body: { accountNumber: ' 99998888 ' } });
  assert.equal(changed.json.data.accountNumber, '99998888');
  assert.equal(changed.json.data.sortCode, '20-00-01');

  const payee = await Payee.create({ companyId: 'old-street', payeeName: 'SEC Payee', accountNumber: '10000001' });
  const edited = await Payee.findOneAndUpdate({ _id: payee._id }, { $set: { accountNumber: '10000002' } }, { returnDocument: 'after' });
  assert.equal(edited.toJSON().accountNumber, '10000002');
  assert.ok((await raw(Payee, payee._id)).accountNumber.startsWith('locked:v1:'));

  // Read through another record, both ways the reports do it.
  const Mortgage = model('Mortgage');
  const m = await Mortgage.collection.insertOne({ companyId: 'old-street', lenderName: 'SEC', paymentAccountId: new mongoose.Types.ObjectId(id) });
  const lean = await Mortgage.findById(m.insertedId).populate('paymentAccountId', 'name sortCode accountNumber').lean();
  const full = await Mortgage.findById(m.insertedId).populate('paymentAccountId', 'name sortCode accountNumber');
  assert.equal(lean.paymentAccountId.accountNumber, '99998888');
  assert.equal(JSON.parse(JSON.stringify(full)).paymentAccountId.accountNumber, '99998888');
  await Mortgage.collection.deleteOne({ _id: m.insertedId });

  assert.ok(await lockSavedBankDetails([Account, Payee]) >= 1);
  assert.equal(await lockSavedBankDetails([Account, Payee]), 0);
  assert.ok((await raw(Account, old._id)).sortCode.startsWith('locked:v1:'));
  assert.deepEqual([(await Account.findById(old._id).lean()).sortCode, (await Account.findById(old._id)).accountNumber], ['11-22-33', '11223344']);

  // A lost or wrong key must never destroy the saved value.
  const before = (await raw(Account, id)).accountNumber;
  process.env.BANK_DETAILS_KEY = 'z'.repeat(40);
  const wrong = await call(`/api/accounts/${id}`, { headers });
  assert.equal(wrong.json.data.accountNumber, before);
  await call(`/api/accounts/${id}`, { method: 'PUT', headers, body: { accountNumber: wrong.json.data.accountNumber, notes: 'x' } });
  assert.equal((await raw(Account, id)).accountNumber, before);
  delete process.env.BANK_DETAILS_KEY;
});

test('FILES: uploads are private and open only for the company that holds them', async () => {
  const headers = auth((await signIn()).json.data.token);
  const asked = [];
  const store = new Map();
  mock.method(cloudinary.uploader, 'upload_stream', (options, done) => ({ end: (buffer) => {
    const id = `${options.folder}/file${store.size}`;
    store.set(`${options.type}|${id}`, buffer);
    done(null, { secure_url: `https://res.cloudinary.com/testcloud/image/${options.type}/s--secret--/v1/${id}.png` });
  } }));
  mock.method(cloudinary.uploader, 'destroy', async (id, { type }) => ({ result: store.delete(`${type}|${id}`) ? 'ok' : 'not found' }));
  mock.method(globalThis, 'fetch', async (address) => {
    const { searchParams, hostname } = new URL(address);
    asked.push(hostname);
    const body = store.get(`${searchParams.get('type')}|${searchParams.get('public_id')}`);
    return new Response(body || '', { status: body ? 200 : 404, headers: { 'content-type': 'image/png' } });
  });
  try {
    const tenant = await model('Tenant').collection.insertOne({ companyId: 'old-street', fullName: 'SEC Tenant' });
    const upload = async (text) => {
      const form = new FormData();
      form.append('file', new Blob([text], { type: 'image/png' }), 'passport.png');
      form.append('documentName', 'SEC');
      form.append('documentType', 'standard');
      return call(`/api/tenants/${tenant.insertedId}/documents`, { method: 'POST', headers, body: form });
    };
    const first = await upload('one');
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const url = first.json.data.fileUrl;
    assert.match(url, /\/image\/authenticated\/v1\/[^/]+\/old-street\/tenants\//);
    assert.ok(!url.includes('s--'), 'the address must not open the file by itself');

    const open = (address, h = headers) => call(`/api/files?url=${encodeURIComponent(address)}`, { headers: h });
    const opened = await open(url);
    assert.equal(opened.status, 200);
    assert.equal(opened.bytes.toString(), 'one');
    assert.match(opened.headers.get('cache-control'), /no-store/);
    assert.equal((await open(url, {})).status, 401);
    assert.equal((await open(url, { ...headers, 'x-company-id': 'homewards' })).status, 404);
    // Not even when the other company saves the address in a record of its own.
    await model('TenantDocument').collection.insertOne({ companyId: 'homewards', documentName: 'SEC', fileUrl: url });
    assert.equal((await open(url, { ...headers, 'x-company-id': 'homewards' })).status, 404);
    for (const bad of ['http://127.0.0.1/x', 'https://res.cloudinary.com/other/image/upload/v1/a.png', 'text', '']) assert.equal((await open(bad)).status, 404);

    // A file from before, still public and then made private, keeps opening with its old address.
    const folder = url.split('/v1/')[1].split('/')[0];
    const oldUrl = `https://res.cloudinary.com/testcloud/image/upload/v5/${folder}/receipts/old%20one.png`;
    await model('TenantDocument').collection.insertOne({ companyId: 'old-street', documentName: 'SEC', fileUrl: oldUrl });
    for (const type of ['upload', 'authenticated']) {
      store.set(`${type}|${folder}/receipts/old one`, 'old');
      assert.equal((await open(oldUrl)).bytes.toString(), 'old');
      store.delete(`${type}|${folder}/receipts/old one`);
    }

    // A new version of the document removes the old file.
    await upload('two');
    assert.equal((await open(url)).status, 404);
    assert.deepEqual([...store.values()].map(String), ['two']);
    assert.ok(asked.every((host) => host === 'api.cloudinary.com'));
  } finally {
    globalThis.fetch = realFetch;
  }
});
