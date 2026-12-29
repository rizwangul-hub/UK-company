import mongoose from 'mongoose';
import CashFlowItem from '../models/CashFlowItem.js';
import CashFlowSettings from '../models/CashFlowSettings.js';
import Property from '../models/Property.js';
import Unit from '../models/Unit.js';
import { apiSuccess, apiError } from '../utils/apiResponse.js';
import { DATE_RE, addItemsFromRecords, buildCashFlow, ukToday } from '../services/cashFlowService.js';
import { cashFlowExcel, cashFlowPdf } from '../services/cashFlowExport.js';

const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };
const handle = (fallback, fn) => async (req, res) => {
  try {
    return await fn(req, res);
  } catch (error) {
    if (error.statusCode) return apiError(res, error.message, error.statusCode);
    if (error.name === 'ValidationError') return apiError(res, Object.values(error.errors)[0]?.message || error.message, 400);
    return apiError(res, fallback, 500, error);
  }
};
const isDate = (value) => typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const dateOrBlank = (value, label) => (!value ? '' : isDate(value) ? value : fail(`${label} is not a valid date.`));
const number = (value, label) => {
  const amount = value === '' || value == null ? NaN : Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : fail(`${label} must be a number.`);
};
const findItem = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) fail('This line was not found.', 404);
  return (await CashFlowItem.findOne({ _id: req.params.id, companyId: req.companyId })) || fail('This line was not found.', 404);
};

const readItem = async (companyId, body) => {
  const direction = body.direction === 'IN' ? 'IN' : 'OUT';
  const type = String(body.type || '');
  if ((direction === 'IN') !== ['Rent', 'Other income'].includes(type)) fail('Choose a type that fits money in or money out.');
  const frequency = String(body.frequency || 'MONTHLY');
  const from = dateOrBlank(body.from, 'The start date');
  const until = dateOrBlank(body.until, 'The end date');
  if (frequency !== 'MONTHLY' && !from) fail(frequency === 'ONCE' ? 'Choose the date.' : 'Choose the first quarterly date.');
  if (from && until && until < from) fail('The end date must not be before the start date.');
  let propertyId = null;
  let unitId = null;
  if (body.propertyId) {
    if (!mongoose.isValidObjectId(body.propertyId) || !(await Property.exists({ _id: body.propertyId, companyId }))) fail('Choose a property from the list.');
    propertyId = body.propertyId;
    if (body.unitId) {
      if (!mongoose.isValidObjectId(body.unitId) || !(await Unit.exists({ _id: body.unitId, companyId, propertyId }))) fail('Choose a unit from the list.');
      unitId = body.unitId;
    }
  }
  return {
    name: String(body.name || ''), direction, type, frequency, from, until: frequency === 'ONCE' ? '' : until,
    isFlexible: direction === 'OUT' && body.isFlexible === true,
    amount: number(body.amount, 'Amount'), day: frequency === 'ONCE' ? Number(from.slice(8)) : number(body.day, 'Day'),
    nonWorkingDay: body.nonWorkingDay === 'PREVIOUS' ? 'PREVIOUS' : 'NEXT', isIncluded: body.isIncluded !== false,
    propertyId, unitId, payee: String(body.payee || ''), note: String(body.note || ''),
  };
};

const report = (req) => buildCashFlow(req.companyId, { to: req.query.to, lateDays: req.query.late });

export const getCashFlow = handle('The cash flow could not be worked out', async (req, res) => apiSuccess(res, await report(req), 'Cash flow ready'));

const sendFile = (render, contentType, extension) => handle('The cash flow file could not be made', async (req, res) => {
  const data = await report(req);
  const buffer = await render(data);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${data.companyId}_Cash_Flow_${data.today}_to_${data.to}.${extension}"`);
  res.setHeader('Content-Length', buffer.length);
  return res.end(buffer);
});
export const exportCashFlowExcel = sendFile(cashFlowExcel, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx');
export const exportCashFlowPdf = sendFile(cashFlowPdf, 'application/pdf', 'pdf');

export const createItem = handle('The line could not be saved', async (req, res) => {
  const item = await CashFlowItem.create({ ...(await readItem(req.companyId, req.body || {})), companyId: req.companyId });
  return apiSuccess(res, item, 'Line added', 201);
});

export const updateItem = handle('The line could not be saved', async (req, res) => {
  const item = await findItem(req);
  item.set(await readItem(req.companyId, req.body || {}));
  await item.save();
  return apiSuccess(res, item, 'Line saved');
});

export const deleteItem = handle('The line could not be removed', async (req, res) => {
  await (await findItem(req)).deleteOne();
  return apiSuccess(res, null, 'Line removed');
});

/** Move or change one single payment or rent. Sending no new date and no new amount puts it back to normal. */
export const changeOnce = handle('The change could not be saved', async (req, res) => {
  const item = await findItem(req);
  const { date, newDate, newAmount } = req.body || {};
  if (!isDate(date)) fail('The date is not valid.');
  const moved = dateOrBlank(newDate, 'The new date');
  const amount = newAmount === '' || newAmount == null ? null : number(newAmount, 'The new amount');
  if (amount !== null && amount < 0) fail('The new amount cannot be below £0.');
  item.changes = item.changes.filter((c) => c.date !== date);
  if (moved || amount !== null) item.changes.push({ date, newDate: moved, newAmount: amount });
  await item.save();
  return apiSuccess(res, item, moved || amount !== null ? 'Change saved' : 'Put back to normal');
});

export const saveSettings = handle('The settings could not be saved', async (req, res) => {
  const { cushion, typedBalance, typedBalanceDate } = req.body || {};
  const set = {};
  if (cushion !== undefined) {
    set.cushion = number(cushion, 'Safety cushion');
    if (set.cushion < 0) fail('Safety cushion cannot be below £0.');
  }
  if (typedBalance === null) Object.assign(set, { typedBalance: null, typedBalanceDate: '' });
  else if (typedBalance !== undefined) {
    if (!isDate(typedBalanceDate) || typedBalanceDate > ukToday()) fail('Choose the date of the balance. It cannot be in the future.');
    Object.assign(set, { typedBalance: number(typedBalance, 'Bank balance'), typedBalanceDate });
  }
  const saved = await CashFlowSettings.findOneAndUpdate({ companyId: req.companyId }, { $set: set }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
  return apiSuccess(res, saved, 'Saved');
});

export const addFromRecords = handle('The lines could not be added', async (req, res) => {
  const added = await addItemsFromRecords(req.companyId);
  return apiSuccess(res, { added }, added ? `${added} line${added === 1 ? '' : 's'} added. Please check the days and amounts.` : 'Every lease and mortgage with an amount is already in the list.');
});
