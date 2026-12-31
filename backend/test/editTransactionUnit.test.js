import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
const { connectTestDatabase } = await import('./helpers/testDatabase.js');
const { default: Property } = await import('../src/models/Property.js');
const { default: Unit } = await import('../src/models/Unit.js');
const { default: Account } = await import('../src/models/Account.js');
const { default: Transaction } = await import('../src/models/Transaction.js');
const { updateComprehensiveTransaction } = await import('../src/services/ledgerService.js');
const { unitTransactionCondition } = await import('../src/services/ledgerScopes.js');

const companyId = 'old-street';
const place = async (name, unitNames) => {
  const property = await Property.create({ companyId, name: `EDU ${name}`, addressLine1: name, city: 'London', postcode: 'E1 1AA' });
  const units = await Unit.create(unitNames.map((unitName) => ({ companyId, propertyId: property._id, unitName })), { ordered: true });
  return { id: property._id, units };
};
let wrong;
let right;
let block;
let account;
let count = 0;
const receipt = (propertyId, unitId) => Transaction.create({
  companyId, transactionDate: '2026-05-11', voucherNo: `EDU-${count += 1}`, transactionType: 'INCOME', accountId: account._id,
  amount: 1100, direction: 'IN', narration: 'Rent', propertyId, unitId,
});
const edit = (tx, updateData) => updateComprehensiveTransaction({ transactionId: tx._id, companyId, updateData });
const clean = async () => {
  const ids = await Property.distinct('_id', { name: /^EDU / });
  await Promise.all([Unit.deleteMany({ propertyId: { $in: ids } }), Property.deleteMany({ name: /^EDU / }),
    Account.deleteMany({ name: /^EDU / }), Transaction.deleteMany({ voucherNo: /^EDU-/ })]);
};

before(async () => {
  await connectTestDatabase();
  await clean();
  wrong = await place('10 Wrong Road', ['12 A', '12 B']);
  right = await place('73 Right Walk', ['73 Right Walk']);
  block = await place('Block', ['Flat 1', 'Flat 2']);
  account = await Account.create({ companyId, name: 'EDU Bank', bankName: 'Test', accountType: 'BANK' });
});
after(async () => {
  await clean();
  await mongoose.disconnect();
});

test('a receipt moved to another property leaves the old unit and shows in the new ledger', async () => {
  const tx = await receipt(wrong.id, wrong.units[1]._id);
  const saved = await edit(tx, { propertyId: String(right.id) });
  assert.equal(String(saved.unitId), String(right.units[0]._id));
  assert.equal(await Transaction.countDocuments({ _id: tx._id, ...await unitTransactionCondition(companyId, right.units[0]) }), 1);
  assert.equal(await Transaction.countDocuments({ _id: tx._id, ...await unitTransactionCondition(companyId, wrong.units[1]) }), 0);
});

test('saving an entry that kept a unit of its old property puts it right', async () => {
  const tx = await receipt(right.id, wrong.units[1]._id);
  assert.equal(String((await edit(tx, { propertyId: String(right.id) })).unitId), String(right.units[0]._id));
});

test('in a building with several units the unit is chosen, never guessed', async () => {
  const tx = await receipt(wrong.id, wrong.units[1]._id);
  assert.equal((await edit(tx, { propertyId: String(block.id) })).unitId, null);
  assert.equal(String((await edit(tx, { propertyId: String(block.id), unitId: String(block.units[1]._id) })).unitId), String(block.units[1]._id));
  await assert.rejects(edit(tx, { propertyId: String(block.id), unitId: String(wrong.units[0]._id) }), /not in the chosen property/);
  await assert.rejects(edit(tx, { propertyId: String(block.units[0]._id) }), /Property not found/);
});

test('an edit of something else keeps the unit', async () => {
  const tx = await receipt(wrong.id, wrong.units[1]._id);
  const saved = await edit(tx, { propertyId: String(wrong.id), narration: 'New text' });
  assert.equal(String(saved.unitId), String(wrong.units[1]._id));
});
