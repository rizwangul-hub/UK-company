import Agent from '../models/Agent.js';
import AgentExpense from '../models/AgentExpense.js';
import AgentSettlement from '../models/AgentSettlement.js';
import Property from '../models/Property.js';
import { round2 } from './ledgerService.js';
import { currentUkMonth } from './landlordStatementService.js';

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Months from start to end inclusive (YYYY-MM). */
export function monthsBetween(start, end) {
  const months = [];
  let [y, m] = start.split('-').map(Number);
  let month = start;
  while (month <= end) {
    months.push(month);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    month = `${y}-${String(m).padStart(2, '0')}`;
  }
  return months;
}

export function ukToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Work out expenses, net, remaining, credit and status for one settlement. */
export function summariseSettlement(settlement, approvedExpenseTotal = 0, today = ukToday()) {
  const expected = round2(settlement.expectedAmount || 0);
  const expenses = round2(approvedExpenseTotal);
  const net = Math.max(0, round2(expected - expenses));
  const paid = round2((settlement.payments || []).reduce((sum, p) => sum + (p.amount || 0), 0));
  const remaining = Math.max(0, round2(net - paid));
  let status = 'PENDING';
  if (remaining === 0) status = 'PAID';
  else if (paid > 0) status = 'PARTIAL';
  else if (new Date(settlement.dueDate).toISOString().slice(0, 10) < today) status = 'OVERDUE';
  return { expected, expenses, net, paid, remaining, credit: Math.max(0, round2(paid - net)), status };
}

export function sumTotals(rows) {
  const totals = { expected: 0, expenses: 0, net: 0, paid: 0, remaining: 0, credit: 0 };
  for (const row of rows) for (const key of Object.keys(totals)) totals[key] = round2(totals[key] + row[key]);
  return totals;
}

/** Upserts that create any missing settlement up to endMonth. Never changes existing ones. */
export function missingSettlementOps(companyId, agents, activePropertyIds, endMonth) {
  const ops = [];
  for (const agent of agents) {
    for (const link of agent.properties || []) {
      if (!(link.monthlyAmount > 0) || !activePropertyIds.has(String(link.propertyId))) continue;
      for (const billingMonth of monthsBetween(link.startMonth, endMonth)) {
        const [y, m] = billingMonth.split('-').map(Number);
        ops.push({
          updateOne: {
            filter: { companyId, propertyId: link.propertyId, billingMonth },
            update: {
              $setOnInsert: {
                agentId: agent._id,
                dueDate: new Date(Date.UTC(y, m - 1, link.dueDay || 1)),
                expectedAmount: link.monthlyAmount,
                payments: [],
              },
            },
            upsert: true,
          },
        });
      }
    }
  }
  return ops;
}

export async function ensureSettlements(companyId) {
  const agents = await Agent.find({ companyId, isArchived: false }).lean();
  const linkedIds = agents.flatMap((a) => a.properties.map((p) => p.propertyId));
  if (!linkedIds.length) return;
  const endMonth = currentUkMonth();
  const [active, existing] = await Promise.all([
    Property.find({ companyId, _id: { $in: linkedIds }, isActive: true }).select('_id').lean(),
    AgentSettlement.find({ companyId, propertyId: { $in: linkedIds } }).select('propertyId billingMonth').lean(),
  ]);
  const have = new Set(existing.map((s) => `${s.propertyId}:${s.billingMonth}`));
  const ops = missingSettlementOps(companyId, agents, new Set(active.map((p) => String(p._id))), endMonth)
    .filter(({ updateOne: { filter } }) => !have.has(`${filter.propertyId}:${filter.billingMonth}`));
  if (!ops.length) return;
  try {
    await AgentSettlement.bulkWrite(ops, { ordered: false });
  } catch (error) {
    // Two requests can create the same month together; the unique index keeps one.
    if (error.code !== 11000) throw error;
  }
}

/** Settlements with calculated figures, newest month first. */
export async function getSettlementRows(companyId, { agentId, from, to } = {}) {
  const filter = { companyId };
  if (agentId) filter.agentId = agentId;
  if (from || to) filter.billingMonth = { ...(from && { $gte: from }), ...(to && { $lte: to }) };

  const [settlements, expenses] = await Promise.all([
    AgentSettlement.find(filter)
      .populate('agentId', 'fullName')
      .populate('propertyId', 'name postcode tenantName')
      .sort({ billingMonth: -1, dueDate: -1 })
      .lean(),
    AgentExpense.find({ ...filter, status: 'APPROVED', isDeleted: false })
      .select('agentId propertyId billingMonth amount')
      .lean(),
  ]);

  const expenseTotals = new Map();
  for (const e of expenses) {
    const key = `${e.agentId}:${e.propertyId}:${e.billingMonth}`;
    expenseTotals.set(key, (expenseTotals.get(key) || 0) + e.amount);
  }
  const today = ukToday();
  return settlements.map((s) => ({
    _id: s._id,
    agentId: s.agentId?._id || null,
    agentName: s.agentId?.fullName || 'Removed agent',
    propertyId: s.propertyId?._id || null,
    propertyName: s.propertyId?.name || 'Removed property',
    tenantName: s.propertyId?.tenantName || '',
    billingMonth: s.billingMonth,
    dueDate: s.dueDate,
    payments: s.payments,
    ...summariseSettlement(s, expenseTotals.get(`${s.agentId?._id}:${s.propertyId?._id}:${s.billingMonth}`), today),
  }));
}
