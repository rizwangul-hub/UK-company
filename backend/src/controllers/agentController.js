import mongoose from 'mongoose';
import Agent from '../models/Agent.js';
import AgentExpense, { AGENT_EXPENSE_STATUSES } from '../models/AgentExpense.js';
import AgentSettlement from '../models/AgentSettlement.js';
import Property from '../models/Property.js';
import cloudinary, { isCloudinaryConfigured, CLOUDINARY_FOLDER } from '../config/cloudinary.js';
import { apiSuccess, apiError } from '../utils/apiResponse.js';
import { round2 } from '../services/ledgerService.js';
import { currentUkMonth } from '../services/landlordStatementService.js';
import { MONTH_RE, ensureSettlements, getSettlementRows, sumTotals } from '../services/agentService.js';
import { buildAgentReport, agentReportExcel, agentReportPdf } from '../services/agentReportService.js';

const EARLIEST_MONTH = '2020-01';

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const handle = (fallback, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof InputError) return apiError(res, error.message, error.status);
    if (error.name === 'ValidationError') return apiError(res, Object.values(error.errors)[0]?.message || error.message, 400);
    console.error(`[Agents] ${fallback}:`, error.message);
    return apiError(res, fallback, 500, error);
  }
};

const requireId = (id, label) => {
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) throw new InputError(`A valid ${label} is required.`);
  return id;
};
const requireAmount = (value) => {
  const amount = round2(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new InputError('Amount must be more than £0.');
  return amount;
};
const requireDate = (value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '') || Number.isNaN(date.getTime())) throw new InputError('A valid date is required.');
  return date;
};
const optionalMonth = (value) => {
  if (!value) return undefined;
  if (!MONTH_RE.test(value)) throw new InputError('Month must be in YYYY-MM format.');
  return value;
};
const text = (value) => (typeof value === 'string' ? value : '');

const findAgent = async (req, id) => {
  const agent = await Agent.findOne({ _id: requireId(id, 'agent'), companyId: req.companyId });
  if (!agent) throw new InputError('Agent not found.', 404);
  return agent;
};

/** Validate linked properties: they belong to this company and to no other active agent. */
const parseProperties = async (companyId, input, agentId = null) => {
  if (!Array.isArray(input)) throw new InputError('Properties must be a list.');
  const links = input.map((item) => {
    const monthlyAmount = round2(item?.monthlyAmount);
    const dueDay = Number(item?.dueDay || 1);
    const startMonth = item?.startMonth || currentUkMonth();
    if (!Number.isFinite(monthlyAmount) || monthlyAmount < 0) throw new InputError('Monthly amount must be £0 or more.');
    if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) throw new InputError('Due day must be between 1 and 28.');
    if (!MONTH_RE.test(startMonth) || startMonth < EARLIEST_MONTH) throw new InputError('Start month must be January 2020 or later.');
    return { propertyId: requireId(item?.propertyId, 'property'), monthlyAmount, dueDay, startMonth };
  });
  const ids = links.map((l) => l.propertyId);
  if (new Set(ids).size !== ids.length) throw new InputError('The same property is listed twice.');
  if (!ids.length) return links;

  if ((await Property.countDocuments({ _id: { $in: ids }, companyId })) !== ids.length) {
    throw new InputError('A selected property does not belong to this company.');
  }
  const other = await Agent.findOne({
    companyId,
    isArchived: false,
    'properties.propertyId': { $in: ids },
    ...(agentId && { _id: { $ne: agentId } }),
  }).lean();
  if (other) throw new InputError(`A selected property is already linked to ${other.fullName}. Remove it there first.`, 409);
  return links;
};

export const getAgents = handle('Failed to load agents', async (req, res) => {
  await ensureSettlements(req.companyId);
  const [agents, rows] = await Promise.all([
    Agent.find({ companyId: req.companyId }).populate('properties.propertyId', 'name postcode tenantName').sort({ isArchived: 1, fullName: 1 }).lean(),
    getSettlementRows(req.companyId),
  ]);
  return apiSuccess(res, {
    agents: agents.map((a) => ({
      ...a,
      properties: a.properties.filter((p) => p.propertyId),
      totals: sumTotals(rows.filter((r) => String(r.agentId) === String(a._id))),
    })),
  });
});

export const createAgent = handle('Failed to add agent', async (req, res) => {
  const { fullName, phone, email, address, notes, properties = [] } = req.body || {};
  const agent = await Agent.create({
    companyId: req.companyId,
    fullName: text(fullName),
    phone: text(phone),
    email: text(email),
    address: text(address),
    notes: text(notes),
    properties: await parseProperties(req.companyId, properties),
  });
  return apiSuccess(res, agent, 'Agent added', 201);
});

export const updateAgent = handle('Failed to update agent', async (req, res) => {
  const agent = await findAgent(req, req.params.id);
  // Record months already owed on the current terms before the terms change
  await ensureSettlements(req.companyId);
  for (const key of ['fullName', 'phone', 'email', 'address', 'notes']) {
    if (req.body?.[key] !== undefined) agent[key] = text(req.body[key]);
  }
  if (req.body?.properties !== undefined) {
    if (agent.isArchived) throw new InputError('Restore this agent before changing their properties.');
    agent.properties = await parseProperties(req.companyId, req.body.properties, agent._id);
  }
  await agent.save();
  return apiSuccess(res, agent, 'Agent updated');
});

export const setAgentArchived = (archive) => handle('Failed to update agent', async (req, res) => {
  const agent = await findAgent(req, req.params.id);
  let removed = 0;
  if (archive && !agent.isArchived) {
    await ensureSettlements(req.companyId);
  } else if (!archive && agent.isArchived) {
    // Do not bill the archived months, and drop properties another agent has taken over
    const month = currentUkMonth();
    const others = await Agent.find({ companyId: req.companyId, isArchived: false, _id: { $ne: agent._id } }).select('properties').lean();
    const taken = new Set(others.flatMap((o) => o.properties.map((p) => String(p.propertyId))));
    const kept = agent.toObject().properties.filter((p) => !taken.has(String(p.propertyId)));
    removed = agent.properties.length - kept.length;
    agent.properties = kept.map((p) => ({ ...p, startMonth: p.startMonth > month ? p.startMonth : month }));
  }
  agent.isArchived = archive;
  agent.archivedAt = archive ? new Date() : null;
  await agent.save();
  const note = removed ? ` ${removed} propert${removed === 1 ? 'y is' : 'ies are'} now with another agent and stayed there.` : '';
  return apiSuccess(res, agent, `${archive ? 'Agent archived.' : 'Agent restored.'}${note}`);
});

export const getSettlements = handle('Failed to load agent payments', async (req, res) => {
  const month = optionalMonth(req.query.month);
  const agentId = req.query.agentId ? requireId(req.query.agentId, 'agent') : undefined;
  await ensureSettlements(req.companyId);
  const settlements = await getSettlementRows(req.companyId, { agentId, from: month, to: month });
  return apiSuccess(res, { settlements, totals: sumTotals(settlements) });
});

const findSettlement = async (req) => {
  const settlement = await AgentSettlement.findOne({ _id: requireId(req.params.id, 'payment record'), companyId: req.companyId });
  if (!settlement) throw new InputError('Payment record not found.', 404);
  return settlement;
};

export const updateSettlement = handle('Failed to update amount', async (req, res) => {
  const expectedAmount = round2(req.body?.expectedAmount);
  if (!Number.isFinite(expectedAmount) || expectedAmount < 0) throw new InputError('Expected amount must be £0 or more.');
  const settlement = await findSettlement(req);
  settlement.expectedAmount = expectedAmount;
  await settlement.save();
  return apiSuccess(res, settlement, 'Expected amount updated');
});

export const addPayment = handle('Failed to record payment', async (req, res) => {
  const { amount, date, method, reference } = req.body || {};
  const settlement = await findSettlement(req);
  settlement.payments.push({ amount: requireAmount(amount), date: requireDate(date), method: method || 'BANK_TRANSFER', reference: text(reference) });
  await settlement.save();
  return apiSuccess(res, settlement, 'Payment recorded', 201);
});

export const deletePayment = handle('Failed to remove payment', async (req, res) => {
  const settlement = await findSettlement(req);
  const payment = settlement.payments.id(requireId(req.params.paymentId, 'payment'));
  if (!payment) throw new InputError('Payment not found.', 404);
  payment.deleteOne();
  await settlement.save();
  return apiSuccess(res, settlement, 'Payment removed');
});

export const getExpenses = handle('Failed to load agent expenses', async (req, res) => {
  const filter = { companyId: req.companyId, isDeleted: false };
  const month = optionalMonth(req.query.month);
  if (month) filter.billingMonth = month;
  if (req.query.agentId) filter.agentId = requireId(req.query.agentId, 'agent');
  const expenses = await AgentExpense.find(filter)
    .populate('agentId', 'fullName')
    .populate('propertyId', 'name')
    .sort({ date: -1, createdAt: -1 })
    .lean();
  return apiSuccess(res, { expenses });
});

const uploadReceipt = async (file) => {
  if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.mimetype)) {
    throw new InputError('Receipt must be a JPG, PNG, WebP or PDF file.');
  }
  if (!isCloudinaryConfigured()) return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
  const result = await new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ folder: `${CLOUDINARY_FOLDER}/agent-expenses`, resource_type: 'auto' }, (err, r) => (err ? reject(err) : resolve(r)))
      .end(file.buffer);
  });
  return result.secure_url;
};

export const createExpense = handle('Failed to add expense', async (req, res) => {
  const { settlementId, date, category, description, amount } = req.body || {};
  const settlement = await AgentSettlement.findOne({ _id: requireId(settlementId, 'property and month'), companyId: req.companyId }).lean();
  if (!settlement) throw new InputError('That property and month was not found.', 404);
  const data = {
    companyId: req.companyId,
    agentId: settlement.agentId,
    propertyId: settlement.propertyId,
    billingMonth: settlement.billingMonth,
    date: requireDate(date),
    category: text(category) || 'Repairs',
    description: text(description),
    amount: requireAmount(amount),
  };
  if (req.file) {
    data.receiptUrl = await uploadReceipt(req.file);
    data.receiptFilename = req.file.originalname;
  }
  return apiSuccess(res, await AgentExpense.create(data), 'Expense added. Approve it to deduct it.', 201);
});

const findExpense = async (req) => {
  const expense = await AgentExpense.findOne({ _id: requireId(req.params.id, 'expense'), companyId: req.companyId, isDeleted: false });
  if (!expense) throw new InputError('Expense not found.', 404);
  return expense;
};

export const setExpenseStatus = handle('Failed to update expense', async (req, res) => {
  if (!AGENT_EXPENSE_STATUSES.includes(req.body?.status)) throw new InputError('Unknown expense status.');
  const expense = await findExpense(req);
  expense.status = req.body.status;
  await expense.save();
  return apiSuccess(res, expense, 'Expense updated');
});

export const deleteExpense = handle('Failed to delete expense', async (req, res) => {
  const expense = await findExpense(req);
  expense.isDeleted = true;
  await expense.save();
  return apiSuccess(res, null, 'Expense deleted');
});

export const exportAgentReport = handle('Failed to create agent report', async (req, res) => {
  const agent = await findAgent(req, req.params.id);
  const from = optionalMonth(req.query.from);
  const to = optionalMonth(req.query.to);
  if (from && to && from > to) throw new InputError('The start month is after the end month.');
  await ensureSettlements(req.companyId);
  const report = await buildAgentReport(req.companyId, agent, { from, to });
  const isPdf = req.params.format === 'pdf';
  if (!isPdf && req.params.format !== 'excel') throw new InputError('Report format must be excel or pdf.');
  const buffer = isPdf ? await agentReportPdf(report) : await agentReportExcel(report);
  res.setHeader('Content-Type', isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="agent-report.${isPdf ? 'pdf' : 'xlsx'}"`);
  return res.send(buffer);
});
