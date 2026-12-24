import Agent from '../models/Agent.js';
import Property from '../models/Property.js';
import RentPayment from '../models/RentPayment.js';
import RentSchedule from '../models/RentSchedule.js';
import { round2 } from './ledgerService.js';
import { loadRentAccounts } from './rentAccountService.js';

/**
 * Live data for the Landlord Rent Statement (Excel).
 *
 * Replaces the old fixed Jul–Sep 2026 snapshot: every figure now comes from the
 * database for the three billing months ending at `endMonth` (default: the
 * current month in UK time).
 *
 *  - Monthly date/amount columns: rent receipts per billing month, plus rent imported from the bank.
 *  - Total rent due / received: the rent accounts of the property's leases up to and including
 *    `endMonth`; a property without a lease uses its RentSchedules.
 */

// Management fee shown in the "M. Fee" column, per property with rent, when the
// property has no linked agent (or the agent's monthly amount is not set).
export const LANDLORD_MANAGEMENT_FEE = -50;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function currentUkMonth(now = new Date()) {
  // en-CA formats as YYYY-MM
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(now);
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]}-${String(y).slice(-2)}`;
}

function formatUkDate(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

function prettyType(type) {
  if (!type) return 'Residential';
  return String(type)
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/** Resolve the three statement months ending at endMonth (YYYY-MM). */
export function resolveStatementMonths(endMonth) {
  const end = endMonth && MONTH_RE.test(endMonth) ? endMonth : currentUkMonth();
  const months = [shiftMonth(end, -2), shiftMonth(end, -1), end];
  const labels = months.map(monthLabel);
  return {
    months,
    labels,
    periodTitle: `${labels[2]} (Statement: ${labels[0]} to ${labels[2]})`,
  };
}

/**
 * Build statement rows for one or more companies.
 * Returns { months, labels, periodTitle, byCompany: Map<companyId, rows[]> }.
 * Each row matches what createOfficialLandlordWorkbook expects
 * (jul/aug/sep are the three statement-month slots, oldest first).
 */
export async function buildLandlordStatementData(companyIds, { endMonth } = {}) {
  const ids = Array.isArray(companyIds) ? companyIds : [companyIds];
  const period = resolveStatementMonths(endMonth);
  const [m1, m2, m3] = period.months;

  const [properties, payments, schedules, agents, rentAccounts] = await Promise.all([
    Property.find({ companyId: { $in: ids }, isActive: true }).sort({ createdAt: 1, _id: 1 }).lean(),
    RentPayment.find({
      companyId: { $in: ids },
      billingMonth: { $in: period.months },
      status: { $ne: 'VOID' },
      isDeleted: { $ne: true },
    })
      .select('propertyId billingMonth amount paymentDate')
      .lean(),
    RentSchedule.find({ companyId: { $in: ids }, billingMonth: { $lte: m3 } })
      .select('propertyId expectedAmount paidAmount')
      .lean(),
    Agent.find({ companyId: { $in: ids }, isArchived: false }).select('properties').lean(),
    Promise.all(ids.map((id) => loadRentAccounts(id))),
  ]);

  // propertyId -> agent's monthly amount
  const agentAmounts = new Map(
    agents.flatMap((a) => a.properties.map((p) => [String(p.propertyId), p.monthlyAmount]))
  );

  // propertyId -> month -> { amt, lastDate }
  const paid = new Map();
  for (const p of payments) {
    const key = String(p.propertyId);
    if (!paid.has(key)) paid.set(key, new Map());
    const byMonth = paid.get(key);
    const slot = byMonth.get(p.billingMonth) || { amt: 0, lastDate: null };
    slot.amt = round2(slot.amt + (p.amount || 0));
    if (!slot.lastDate || new Date(p.paymentDate) > slot.lastDate) slot.lastDate = new Date(p.paymentDate);
    byMonth.set(p.billingMonth, slot);
  }

  // propertyId -> { due, received }
  const totals = new Map();
  for (const s of schedules) {
    const key = String(s.propertyId);
    const t = totals.get(key) || { due: 0, received: 0 };
    t.due = round2(t.due + (s.expectedAmount || 0));
    t.received = round2(t.received + (s.paidAmount || 0));
    totals.set(key, t);
  }

  // Rent that came through the bank statement import has no receipt, only its bank entry.
  const accountTotals = new Map();
  const commissions = new Map();
  for (const { accounts, unlinked, bankOnlyReceipts } of rentAccounts) {
    for (const tx of bankOnlyReceipts) {
      const key = String(tx.propertyId?._id || '');
      const month = new Date(tx.transactionDate).toISOString().slice(0, 7);
      if (!key || !period.months.includes(month)) continue;
      if (!paid.has(key)) paid.set(key, new Map());
      const slot = paid.get(key).get(month) || { amt: 0, lastDate: null };
      slot.amt = round2(slot.amt + tx.amount);
      if (!slot.lastDate || new Date(tx.transactionDate) > slot.lastDate) slot.lastDate = new Date(tx.transactionDate);
      paid.get(key).set(month, slot);
    }
    for (const { lease, property, openingBalance, rows } of accounts) {
      const upToEnd = rows.filter((r) => r.billingMonth <= m3);
      if (!lease || (!upToEnd.length && !openingBalance)) continue;
      const key = String(property?._id || '');
      const t = accountTotals.get(key) || { due: 0, received: 0 };
      t.due = round2(t.due + openingBalance + upToEnd.reduce((sum, r) => sum + r.charged, 0));
      t.received = round2(t.received + upToEnd.reduce((sum, r) => sum + r.received, 0));
      accountTotals.set(key, t);
      if (lease.agentCommission > 0 && lease.status === 'ACTIVE') {
        commissions.set(key, round2((commissions.get(key) || 0) + lease.agentCommission));
      }
    }
    const bankOnly = new Set(bankOnlyReceipts);
    for (const tx of unlinked) {
      const key = String(tx.propertyId?._id || '');
      if (!key || new Date(tx.transactionDate).toISOString().slice(0, 7) > m3) continue;
      // Never set rent of an unknown tenant against the debt of a known one, or count a receipt twice.
      if (accountTotals.has(key) || !bankOnly.has(tx)) continue;
      const t = totals.get(key) || { due: 0, received: 0 };
      t.received = round2(t.received + tx.amount);
      totals.set(key, t);
    }
  }

  const slotFor = (key, month) => {
    const s = paid.get(key)?.get(month);
    return s && s.amt > 0 ? { date: formatUkDate(s.lastDate), amt: s.amt } : { date: '-', amt: 0 };
  };

  const byCompany = new Map(ids.map((id) => [id, []]));
  for (const p of properties) {
    const key = String(p._id);
    const list = byCompany.get(p.companyId);
    if (!list) continue;
    const rent = p.contractualRent || 0;
    const status = p.status || (p.tenantName ? 'Occupied' : 'Available');
    const t = accountTotals.get(key) || totals.get(key) || { due: 0, received: 0 };
    list.push({
      no: list.length + 1,
      name: p.name || `Property ${list.length + 1}`,
      rent,
      mFee: rent > 0 ? -(commissions.get(key) || agentAmounts.get(key) || -LANDLORD_MANAGEMENT_FEE) : 0,
      dueDate: '1st',
      type: prettyType(p.propertyType),
      status,
      tenant: p.tenantName || 'Vacant',
      jul: slotFor(key, m1),
      aug: slotFor(key, m2),
      sep: slotFor(key, m3),
      dueHistorical: t.due,
      received: t.received,
    });
  }

  return { ...period, byCompany };
}
