import mongoose from 'mongoose';
import Category from '../models/Category.js';
import Property from '../models/Property.js';
import Transaction from '../models/Transaction.js';
import Unit from '../models/Unit.js';
import Voucher from '../models/Voucher.js';
import { resolveAndValidateCategoryHierarchy } from './categoryService.js';
import { generateVoucherNo, inSession, recordAuditLog, round2 } from './ledgerService.js';

/**
 * Journal voucher (JV; first called GV, so the code still says gv): moves an amount from one head to another without touching any bank or cash account.
 *
 * Example: the rent is £100, the agent sends £70 and spends £30 on a repair. A JV of £30 taken from Rent and
 * put to Repairs makes the rent £100 and the repair £30, while the bank still shows the £70 that arrived.
 *
 * It is saved as two entries that share one voucher: an IN entry on the first head and an OUT entry on the
 * second. They have no accountId, and gvKind says what sort of head each one is on. The two are always
 * changed, deleted and restored together, so a JV can never be out of balance.
 */

const EXPENSE_TYPES = ['OPERATING_EXPENSE', 'EXPENSE', 'FINANCE_COST'];
const kindOf = (category) => (category.type === 'INCOME' || category.isRentalHead ? 'INCOME' : EXPENSE_TYPES.includes(category.type) ? 'EXPENSE' : 'OTHER');
const isRent = (category) => category.isRentalHead || /^\s*rent\s*$/i.test(category.name);

/** What a ledger shows where the bank account's name would be. */
export const accountLabel = (tx, otherwise = 'Bank Account') => tx.accountId?.name || (tx.gvKind ? 'JV' : otherwise);

/**
 * Entries of one type. A JV entry is counted by its head and not by its direction, so £30 taken off Repairs
 * is in the expense ledger (as a credit) and never in the income ledger.
 */
export const entriesOfType = (type) => (['INCOME', 'EXPENSE'].includes(type)
  ? { $or: [{ transactionType: type, gvKind: { $nin: ['INCOME', 'EXPENSE'].filter((kind) => kind !== type) } }, { gvKind: type }] }
  : { transactionType: type });

/** -1 when a JV entry takes money off its own head (income going out, or a cost coming back), otherwise 1. */
export const gvSign = (tx) => ((tx.gvKind === 'INCOME' && tx.direction === 'OUT') || (tx.gvKind === 'EXPENSE' && tx.direction === 'IN') ? -1 : 1);

const findHead = async (companyId, id, side) => {
  const category = id && mongoose.Types.ObjectId.isValid(id) ? await Category.findOne({ _id: id, companyId }).lean() : null;
  if (!category) throw new Error(`Choose the head on the "${side}" side.`);
  return category;
};

/** Checks every detail of a JV and returns the fields both entries share and those of each side. */
const prepare = async (companyId, { transactionDate, amount, fromCategoryId, toCategoryId, propertyId, unitId, narration, reference }) => {
  const date = new Date(transactionDate);
  if (!transactionDate || Number.isNaN(date.getTime())) throw new Error('JV date is not valid.');
  const total = round2(amount);
  if (!(total > 0) || !Number.isFinite(total)) throw new Error('JV amount must be more than zero.');
  const text = String(narration || '').trim();
  if (!text) throw new Error('Write the details of the JV.');

  const from = await findHead(companyId, fromCategoryId, 'Credit');
  const to = await findHead(companyId, toCategoryId, 'Debit');
  if (String(from._id) === String(to._id)) throw new Error('The two sides of a JV must be different heads.');

  if (propertyId && !(mongoose.Types.ObjectId.isValid(propertyId) && await Property.exists({ _id: propertyId, companyId }))) {
    throw new Error('Property not found in active company.');
  }
  if (unitId && !(propertyId && mongoose.Types.ObjectId.isValid(unitId) && await Unit.exists({ _id: unitId, companyId, propertyId }))) {
    throw new Error('This unit is not in the chosen property.');
  }
  // Rent without a place could not be put in any tenant's ledger.
  if ([from, to].some(isRent)) {
    if (!propertyId) throw new Error('Choose the property, so the rent goes into the right tenant\'s ledger.');
    if (!unitId && await Unit.countDocuments({ companyId, propertyId, isActive: true }) > 1) {
      throw new Error('This property has several units. Choose the unit, so the rent goes into the right tenant\'s ledger.');
    }
  }

  const side = async (category, direction) => ({
    ...await resolveAndValidateCategoryHierarchy({ companyId, categoryId: category._id }),
    gvKind: kindOf(category),
    direction,
    transactionType: direction === 'IN' ? 'INCOME' : 'EXPENSE',
  });
  return {
    shared: {
      transactionDate: date, amount: total, propertyId: propertyId || null, unitId: unitId || null,
      periodMonth: date.toISOString().slice(0, 7), narration: text, reference: String(reference || '').trim(),
    },
    sides: [await side(from, 'IN'), await side(to, 'OUT')],
  };
};

const auditEntry = (action, userId, userName, reason, changes) => ({
  action, performedBy: userId, performedByName: userName, performedAt: new Date(), reason, changes,
});

export const createGv = async ({ companyId, userId = null, userName = 'System Operator', receiptUrl = '', receiptFilename = '', ...details }) => {
  const { shared, sides } = await prepare(companyId, details);
  const documents = receiptUrl ? [{ title: receiptFilename || 'Receipt', url: receiptUrl, docType: 'RECEIPT', uploadedAt: new Date() }] : [];
  const receipt = { receiptUrl, receiptFilename, documents };
  const voucherNo = await generateVoucherNo('JV', companyId);

  const entries = await inSession(async (session) => {
    const options = { session, ordered: true };
    const [voucher] = await Voucher.create([{
      companyId, voucherNumber: voucherNo, voucherDate: shared.transactionDate, voucherType: 'ADJUSTMENT',
      description: shared.narration, totalAmount: shared.amount, reference: shared.reference, ...receipt, createdBy: userId,
    }], options);
    return Transaction.insertMany(sides.map((side) => ({
      companyId, voucherNo, voucherId: voucher._id, ...shared, ...side, ...receipt, createdBy: userId,
      auditHistory: [auditEntry('CREATED', userId, userName, 'JV posted', { amount: shared.amount, direction: side.direction })],
    })), options);
  });
  for (const entry of entries) {
    await recordAuditLog({
      companyId, entityId: entry._id, voucherNo, action: 'CREATED', performedBy: userId, performedByName: userName,
      reason: 'JV posted', changes: { amount: entry.amount, direction: entry.direction },
    });
  }
  return entries;
};

/** Both entries of a JV, the credit side ("from") first. */
export const gvEntries = async (entry) => {
  const pair = await Transaction.find({ companyId: entry.companyId, voucherId: entry.voucherId, gvKind: { $ne: null } }).lean();
  if (pair.length !== 2) throw new Error('One side of this JV is missing, so it cannot be changed.');
  return pair.sort((a) => (a.direction === 'IN' ? -1 : 1));
};

/** Saves a change on both entries and the voucher, and writes the history. Returns the entry that was asked for. */
const savePair = async (entry, pair, { action, userId, userName, reason, fields, voucher }) => {
  const plans = pair.map((leg, i) => {
    const next = fields(leg, i);
    const changes = Object.fromEntries(Object.keys(next)
      .filter((key) => String(next[key] ?? '') !== String(leg[key] ?? ''))
      .map((key) => [key, { from: leg[key] ?? null, to: next[key] }]));
    return { leg, next, changes };
  });
  await inSession(async (session) => {
    for (const { leg, next, changes } of plans) {
      await Transaction.updateOne(
        { _id: leg._id, companyId: leg.companyId },
        { $set: next, $push: { auditHistory: auditEntry(action, userId, userName, reason, changes) } },
        { session },
      );
    }
    await Voucher.updateOne({ _id: entry.voucherId, companyId: entry.companyId }, { $set: voucher }, { session });
  });
  for (const { leg, changes } of plans) {
    await recordAuditLog({
      companyId: leg.companyId, entityId: leg._id, voucherNo: leg.voucherNo, action, performedBy: userId, performedByName: userName, reason, changes, snapshot: leg,
    });
  }
  return Transaction.findOne({ _id: entry._id, companyId: entry.companyId });
};

/** The amount, date, place and details change on both sides; the head changes on the side that was opened. */
export const updateGv = async (entry, data, { userId, userName, reason }) => {
  const pair = await gvEntries(entry);
  const headOf = (leg) => {
    const chosen = String(leg._id) === String(entry._id) ? data.subHeadId || data.categoryId || data.headId : null;
    return chosen || leg.categoryId;
  };
  const pick = (key) => (data[key] !== undefined ? data[key] : entry[key]);
  const moved = data.propertyId !== undefined && String(data.propertyId || '') !== String(entry.propertyId || '');
  const { shared, sides } = await prepare(entry.companyId, {
    transactionDate: data.transactionDate || entry.transactionDate,
    amount: pick('amount'), narration: pick('narration'), reference: pick('reference'), propertyId: pick('propertyId'),
    unitId: moved ? data.unitId || null : pick('unitId'), // a unit of the old property is not kept
    fromCategoryId: headOf(pair[0]), toCategoryId: headOf(pair[1]),
  });
  return savePair(entry, pair, {
    action: 'EDITED', userId, userName, reason: reason || 'JV edited',
    fields: (leg, i) => ({ ...shared, ...sides[i] }),
    voucher: { voucherDate: shared.transactionDate, description: shared.narration, totalAmount: shared.amount, reference: shared.reference },
  });
};

export const deleteGv = async (entry, { userId, userName, reason }) => savePair(entry, await gvEntries(entry), {
  action: 'DELETED', userId, userName, reason: reason || 'Voided and moved to Recycle Bin',
  fields: () => ({ status: 'VOID', isDeleted: true, deletedAt: new Date(), deletedBy: userId, deletionReason: reason || 'Voided by user' }),
  voucher: { status: 'VOID' },
});

export const restoreGv = async (entry, { userId, userName, reason }) => savePair(entry, await gvEntries(entry), {
  action: 'RESTORED', userId, userName, reason: reason || 'Restored from Recycle Bin',
  fields: () => ({ status: 'POSTED', isDeleted: false, restoredAt: new Date(), restoredBy: userId, deletionReason: '' }),
  voucher: { status: 'POSTED' },
});
