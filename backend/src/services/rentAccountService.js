import RentPayment from '../models/RentPayment.js';
import RentSchedule from '../models/RentSchedule.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import Tenant from '../models/Tenant.js';
import Transaction from '../models/Transaction.js';
import Unit from '../models/Unit.js';
import '../models/Property.js';
import '../models/Account.js';
import { round2 } from './ledgerService.js';
import { rentTransactionCondition } from './ledgerScopes.js';

/**
 * Rent accounts: one running account per lease, worked out from the records each time it is read.
 *
 *   owed at start + rent due - rent received - agent commission = balance owed
 *
 * Rent received includes rent imported from the bank statement, matched to a lease by its
 * property, unit and date. Rent that fits no lease is returned separately, never guessed.
 */

const DAY = 86400000;
const formatGBP = (amount) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(amount);
const MONTH_STEP = { MONTHLY: 1, QUARTERLY: 3, ANNUAL: 12 };
const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const monthOf = (date) => new Date(date).toISOString().slice(0, 7);
const addMonths = (month, count) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + count, 1)).toISOString().slice(0, 7);
};
const dayStart = (date) => new Date(`${new Date(date).toISOString().slice(0, 10)}T00:00:00.000Z`);
const placeName = (property, unit) => unit?.unitName || property?.name || 'Property';
const byStart = (a, b) => new Date(a.startDate) - new Date(b.startDate);
const hasEnded = (lease) => ['TERMINATED', 'EXPIRED'].includes(lease.status) && lease.endDate;

/** The lease a bank receipt belongs to, or null when no single lease clearly fits. */
export const findLeaseForReceipt = (tx, leases, unitCount) => {
  const date = new Date(tx.transactionDate);
  const fitting = leases
    .filter((l) => idOf(l.propertyId) === idOf(tx.propertyId))
    .filter((l) => idOf(l.unitId) === idOf(tx.unitId) || (unitCount <= 1 && (!l.unitId || !tx.unitId)))
    .filter((l) => !hasEnded(l) || date <= new Date(new Date(l.endDate).getTime() + 60 * DAY))
    .sort(byStart);
  if (fitting.length <= 1) return fitting[0] || null;
  return fitting.filter((l) => new Date(l.startDate) <= date).pop()
    || fitting.find((l) => new Date(l.startDate) <= new Date(date.getTime() + 31 * DAY))
    || null;
};

export const composeRentAccounts = ({ leases, schedules, payments, transactions, unitCounts = new Map(), now = new Date() }) => {
  const accounts = new Map();
  const open = (key, details) => {
    if (!accounts.has(key)) accounts.set(key, { openingBalance: 0, lease: null, ...details, rows: [] });
    return accounts.get(key);
  };
  for (const lease of leases) {
    open(idOf(lease), {
      lease,
      tenantId: idOf(lease.tenantId),
      property: lease.propertyId,
      unit: lease.unitId,
      openingBalance: lease.accountStartDate ? round2(lease.openingBalance || 0) : 0,
    });
  }

  // A schedule or receipt already names its tenant; find that tenant's lease for the property.
  const accountOf = (record) => {
    if (accounts.has(idOf(record.agreementId))) return accounts.get(idOf(record.agreementId));
    const lease = leases
      .filter((l) => idOf(l.tenantId) === idOf(record.tenantId) && idOf(l.propertyId) === idOf(record.propertyId)
        && (!l.unitId || !record.unitId || idOf(l.unitId) === idOf(record.unitId)))
      .sort(byStart).pop();
    if (lease) return accounts.get(idOf(lease));
    return open(`${idOf(record.tenantId)}:${idOf(record.propertyId)}:${idOf(record.unitId)}`, {
      tenantId: idOf(record.tenantId), property: record.propertyId, unit: record.unitId,
    });
  };

  const chargeRow = (account, billingMonth, date, amount) => ({
    date,
    billingMonth,
    voucherNo: `INV-${billingMonth}`,
    detail: `Rent due for ${placeName(account.property, account.unit)} - ${billingMonth}`,
    transactionType: 'RENT_DUE',
    categoryName: 'Rent Invoice',
    charged: round2(amount),
    received: 0,
    accountName: '-',
  });
  const receiptRow = (date, billingMonth, voucherNo, detail, amount, accountName) => ({
    date, billingMonth, voucherNo, detail, transactionType: 'RENT_PAID', categoryName: 'Rent Receipt',
    charged: 0, received: round2(amount), accountName: accountName || 'Bank Account',
  });

  for (const s of schedules) {
    if (!s.tenantId) continue; // billed to the property only: the lease below supplies the rent due
    const account = accountOf(s);
    account.rows.push(chargeRow(account, s.billingMonth, s.dueDate, s.expectedAmount));
  }
  const namedReceipts = new Set();
  for (const p of payments) {
    if (!p.tenantId) continue; // its bank entry is matched to a lease below
    if (p.transactionId) namedReceipts.add(idOf(p.transactionId));
    accountOf(p).rows.push(receiptRow(
      p.paymentDate, p.billingMonth, p.receiptRef || `REC-${idOf(p).slice(-4)}`,
      p.notes || `Rent Payment Receipt — ${p.billingMonth}`, p.amount, p.receivingAccountId?.name
    ));
  }
  const unlinked = [];
  for (const tx of transactions) {
    if (namedReceipts.has(idOf(tx))) continue;
    const lease = findLeaseForReceipt(tx, leases, unitCounts.get(idOf(tx.propertyId)) || 0);
    if (!lease) { unlinked.push(tx); continue; }
    accounts.get(idOf(lease)).rows.push(receiptRow(
      tx.transactionDate, monthOf(tx.transactionDate), tx.voucherNo, tx.narration || 'Rent received', tx.amount, tx.accountId?.name
    ));
  }

  for (const account of accounts.values()) {
    const { lease } = account;
    if (lease) {
      const accountStart = lease.accountStartDate ? dayStart(lease.accountStartDate) : null;
      // Everything before the account start is already inside the opening balance.
      if (accountStart) account.rows = account.rows.filter((r) => new Date(r.date) >= accountStart);

      const known = account.rows.map((r) => r.billingMonth).filter(Boolean).sort();
      const firstMonth = accountStart ? monthOf(accountStart) : known[0];
      const step = MONTH_STEP[lease.paymentFrequency || 'MONTHLY'];
      if (firstMonth && step && lease.rentAmount > 0) {
        const nextLease = leases
          .filter((l) => l !== lease && idOf(l.propertyId) === idOf(lease.propertyId) && idOf(l.unitId) === idOf(lease.unitId)
            && new Date(l.startDate) > new Date(lease.startDate))
          .sort(byStart)[0];
        const limits = [now];
        if (hasEnded(lease)) limits.push(new Date(lease.endDate));
        if (nextLease) limits.push(new Date(new Date(nextLease.startDate).getTime() - 1));
        const until = new Date(Math.min(...limits));
        const billed = new Set(account.rows.filter((r) => r.transactionType === 'RENT_DUE').map((r) => r.billingMonth));
        const dueDay = String(Math.min(Math.max(Number(lease.rentDueDay) || 1, 1), 28)).padStart(2, '0');
        for (let month = firstMonth; month <= monthOf(until); month = addMonths(month, step)) {
          const due = new Date(`${month}-${dueDay}T00:00:00.000Z`);
          if (billed.has(month) || due > until || (accountStart && due < accountStart)) continue;
          account.rows.push(chargeRow(account, month, due, lease.rentAmount));
        }
      }
      if (lease.agentCommission > 0) {
        account.rows.push(...account.rows.filter((r) => r.charged > 0).map((r) => ({
          ...r,
          voucherNo: `COM-${r.billingMonth}`,
          detail: `Commission kept by the agent - ${r.billingMonth}`,
          transactionType: 'AGENT_COMMISSION',
          categoryName: 'Agent Commission',
          charged: 0,
          received: round2(Math.min(lease.agentCommission, r.charged)),
        })));
      }
    }
    account.rows = account.rows
      .map((r) => ({ ...r, propertyName: account.property?.name || '-', unitName: account.unit?.unitName || '-' }))
      .sort((a, b) => new Date(a.date) - new Date(b.date) || b.charged - a.charged);
  }
  return { accounts: [...accounts.values()], unlinked };
};

/** Read a company's records and work out every rent account. */
export const loadRentAccounts = async (companyId, now = new Date()) => {
  const rentOnly = await rentTransactionCondition(companyId);
  const [leases, schedules, payments, transactions, units] = await Promise.all([
    TenancyAgreement.find({ companyId }).populate('propertyId', 'name').populate('unitId', 'unitName').lean(),
    RentSchedule.find({ companyId }).populate('propertyId', 'name').populate('unitId', 'unitName').lean(),
    RentPayment.find({ companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } })
      .populate('propertyId', 'name').populate('unitId', 'unitName').populate('receivingAccountId', 'name').lean(),
    Transaction.find({ companyId, status: 'POSTED', isDeleted: { $ne: true }, transactionType: 'INCOME', $and: [rentOnly] })
      .select('transactionDate voucherNo narration amount propertyId unitId accountId')
      .populate('propertyId', 'name').populate('unitId', 'unitName').populate('accountId', 'name').lean(),
    Unit.find({ companyId, isActive: true }).select('propertyId').lean(),
  ]);
  const unitCounts = new Map();
  for (const u of units) unitCounts.set(idOf(u.propertyId), (unitCounts.get(idOf(u.propertyId)) || 0) + 1);
  const withReceipt = new Set(payments.map((p) => idOf(p.transactionId)));
  return {
    ...composeRentAccounts({ leases, schedules, payments, transactions, unitCounts, now }),
    bankOnlyReceipts: transactions.filter((tx) => !withReceipt.has(idOf(tx))),
  };
};

/** Balance forward, period totals and rows for one or more rent accounts. */
export const runRentAccounts = (accounts, { periodStart, periodEnd } = {}) => {
  let balance = round2(accounts.reduce((sum, a) => sum + a.openingBalance, 0));
  let openingBalance = balance;
  let totalCharged = 0;
  let totalReceived = 0;
  let totalCommission = 0;
  const entries = [];
  const rows = accounts.length === 1
    ? accounts[0].rows
    : accounts.flatMap((a) => a.rows).sort((a, b) => new Date(a.date) - new Date(b.date) || b.charged - a.charged);
  for (const row of rows) {
    const date = new Date(row.date);
    if (periodEnd && date > periodEnd) break;
    balance = round2(balance + row.charged - row.received);
    if (periodStart && date < periodStart) {
      openingBalance = balance;
      continue;
    }
    totalCharged = round2(totalCharged + row.charged);
    totalReceived = round2(totalReceived + row.received);
    if (row.transactionType === 'AGENT_COMMISSION') totalCommission = round2(totalCommission + row.received);
    entries.push({ ...row, _id: `TENANT_ROW_${entries.length}`, runningBalance: balance });
  }
  return { entries, openingBalance, closingBalance: balance, totalCharged, totalReceived, totalCommission };
};

/** Statement of account for one tenant: shared by the ledger screen and the PDF/Excel export. */
export const buildTenantLedger = async ({ companyId, tenantId, periodStart, periodEnd }) => {
  const { accounts } = await loadRentAccounts(companyId);
  return runRentAccounts(accounts.filter((a) => a.tenantId === String(tenantId)), { periodStart, periodEnd });
};

/** One line per lease: what was due, what came in and what is still owed. */
export const buildAllTenantsLedger = async ({ companyId, periodStart, periodEnd }) => {
  const [{ accounts, unlinked }, tenants] = await Promise.all([
    loadRentAccounts(companyId),
    Tenant.find({ companyId }).select('fullName').lean(),
  ]);
  const names = new Map(tenants.map((t) => [String(t._id), t.fullName]));
  const total = { openingBalance: 0, closingBalance: 0, totalCharged: 0, totalReceived: 0, totalCommission: 0 };
  const lines = [];
  for (const account of accounts) {
    const ledger = runRentAccounts([account], { periodStart, periodEnd });
    if (!ledger.entries.length && !ledger.closingBalance) continue;
    for (const key of Object.keys(total)) total[key] = round2(total[key] + ledger[key]);
    const tenantName = names.get(account.tenantId) || 'Removed tenant';
    lines.push({
      date: ledger.entries.at(-1)?.date || periodEnd || new Date(),
      voucherNo: account.lease?.agreementRef || '-',
      detail: ledger.openingBalance ? `${tenantName} (owed at start ${formatGBP(ledger.openingBalance)})` : tenantName,
      transactionType: 'RENT_ACCOUNT',
      categoryName: 'Rent Account',
      charged: ledger.totalCharged,
      received: ledger.totalReceived,
      accountName: '-',
      propertyName: account.property?.name || '-',
      unitName: account.unit?.unitName || '-',
      tenantName,
      runningBalance: ledger.closingBalance,
    });
  }
  lines.sort((a, b) => b.runningBalance - a.runningBalance);

  // Shown for information only: this rent is in no tenant's balance until a lease exists for it.
  const loose = new Map();
  for (const tx of unlinked) {
    const date = new Date(tx.transactionDate);
    if ((periodStart && date < periodStart) || (periodEnd && date > periodEnd)) continue;
    const key = `${idOf(tx.propertyId)}:${idOf(tx.unitId)}`;
    const line = loose.get(key) || { property: tx.propertyId, unit: tx.unitId, amount: 0, count: 0, date };
    line.amount = round2(line.amount + tx.amount);
    line.count += 1;
    if (date > line.date) line.date = date;
    loose.set(key, line);
  }
  for (const line of loose.values()) {
    lines.push({
      date: line.date,
      voucherNo: 'NO LEASE',
      detail: `${formatGBP(line.amount)} rent received (${line.count}) but no matching lease. Add or correct the lease.`,
      transactionType: 'RENT_UNLINKED',
      categoryName: 'Needs a lease',
      charged: 0,
      received: 0,
      accountName: '-',
      propertyName: line.property?.name || 'No property chosen',
      unitName: line.unit?.unitName || '-',
      tenantName: '',
      runningBalance: 0,
    });
  }
  return { ...total, entries: lines.map((line, i) => ({ ...line, _id: `TENANT_ROW_${i}` })) };
};
