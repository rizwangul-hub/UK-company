import mongoose from 'mongoose';
import RentPayment from '../models/RentPayment.js';
import RentSchedule from '../models/RentSchedule.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import Tenant from '../models/Tenant.js';
import Transaction from '../models/Transaction.js';
import Unit from '../models/Unit.js';
import Property from '../models/Property.js';
import '../models/Account.js';
import { round2 } from './ledgerService.js';
import { rentTransactionCondition } from './ledgerScopes.js';
import { accountLabel, entriesOfType, gvSign } from './gvService.js';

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
const ukDay = (date) => date.toISOString().slice(0, 10).split('-').reverse().join('/');
const dayInMonth = (month, day) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())));
};
/** The rent period a bill covers: it runs from the lease's start day, and contains the due date. */
const rentPeriodText = (lease, due) => {
  const startDay = new Date(lease.startDate).getUTCDate();
  let month = monthOf(due);
  if (dayInMonth(month, startDay) > new Date(due)) month = addMonths(month, -1);
  const end = dayInMonth(addMonths(month, MONTH_STEP[lease.paymentFrequency || 'MONTHLY'] || 1), startDay);
  return `Rent for ${ukDay(dayInMonth(month, startDay))} - ${ukDay(new Date(end.getTime() - DAY))}`;
};
const placeName = (property, unit) => unit?.unitName || property?.name || 'Property';
const byStart = (a, b) => new Date(a.startDate) - new Date(b.startDate);
const hasEnded = (lease) => ['TERMINATED', 'EXPIRED'].includes(lease.status) && lease.endDate;

/** A JV says what it was for, because no money reached the bank. */
const receiptText = (tx) => (tx.gvKind ? `JV: ${tx.narration}` : tx.narration || 'Rent received');

const receiptRow = (transactionId, date, billingMonth, voucherNo, detail, amount, accountName) => ({
  transactionId: idOf(transactionId) || null, // the bank entry to open for an edit or a delete
  date, billingMonth, voucherNo, detail, transactionType: 'RENT_PAID', categoryName: 'Rent Receipt',
  charged: 0, received: round2(amount), accountName: accountName || 'Bank Account',
});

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

/** The same lease entered twice must not bill the tenant twice: keep one and point the other at it. */
const mergeDuplicateLeases = (all) => {
  const kept = new Map();
  const keptIdOf = new Map();
  const ordered = [...all].sort((a, b) => Boolean(b.accountStartDate) - Boolean(a.accountStartDate) || !!hasEnded(a) - !!hasEnded(b));
  for (const lease of ordered) {
    const key = [idOf(lease.tenantId), idOf(lease.propertyId), idOf(lease.unitId), dayStart(lease.startDate).getTime()].join(':');
    if (!kept.has(key)) kept.set(key, lease);
    keptIdOf.set(idOf(lease), idOf(kept.get(key)));
  }
  return { leases: [...kept.values()], keptIdOf };
};

export const composeRentAccounts = ({ leases: allLeases, schedules, payments, transactions, unitCounts = new Map(), now = new Date() }) => {
  const { leases, keptIdOf } = mergeDuplicateLeases(allLeases);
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
    const keptId = keptIdOf.get(idOf(record.agreementId));
    if (keptId) return accounts.get(keptId);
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
    detail: account.lease?.startDate ? rentPeriodText(account.lease, date) : `Rent for ${billingMonth.split('-').reverse().join('/')}`,
    transactionType: 'RENT_DUE',
    categoryName: 'Rent Invoice',
    charged: round2(amount),
    received: 0,
    accountName: '-',
  });

  for (const s of schedules) {
    if (!s.tenantId) continue; // billed to the property only: the lease below supplies the rent due
    const account = accountOf(s);
    if (account.lease && account.rows.some((r) => r.charged > 0 && r.billingMonth === s.billingMonth)) continue; // one bill a month
    account.rows.push(chargeRow(account, s.billingMonth, s.dueDate, s.expectedAmount));
  }
  const namedReceipts = new Set();
  for (const p of payments) {
    if (!p.tenantId) continue; // its bank entry is matched to a lease below
    if (p.transactionId) namedReceipts.add(idOf(p.transactionId));
    accountOf(p).rows.push({ ...receiptRow(
      p.transactionId, p.paymentDate, p.billingMonth, p.receiptRef || `REC-${idOf(p).slice(-4)}`,
      p.notes || `Rent Payment Receipt — ${p.billingMonth}`, p.amount, p.receivingAccountId?.name
    ), paidFor: p.billingMonth });
  }
  const unlinked = [];
  for (const tx of transactions) {
    if (namedReceipts.has(idOf(tx))) continue;
    const lease = findLeaseForReceipt(tx, leases, unitCounts.get(idOf(tx.propertyId)) || 0);
    if (!lease) { unlinked.push(tx); continue; }
    accounts.get(idOf(lease)).rows.push(receiptRow(
      tx, tx.transactionDate, monthOf(tx.transactionDate), tx.voucherNo, receiptText(tx), tx.amount, accountLabel(tx)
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
          detail: 'Commission kept by the agent',
          transactionType: 'AGENT_COMMISSION',
          categoryName: 'Agent Commission',
          charged: 0,
          received: round2(Math.min(lease.agentCommission, r.charged)),
        })));
      }
    }
    account.rows = account.rows
      .map((r) => ({ ...r, description: r.transactionType === 'RENT_PAID' && r.accountName !== 'JV' ? 'Payment' : r.detail, propertyName: account.property?.name || '-', unitName: account.unit?.unitName || '-' }))
      .sort((a, b) => new Date(a.date) - new Date(b.date) || b.charged - a.charged);
  }
  return { accounts: [...accounts.values()], unlinked, accountOf };
};

/** Read a company's records and work out every rent account. */
export const loadRentAccounts = async (companyId, now = new Date()) => {
  const rentOnly = await rentTransactionCondition(companyId);
  const [leases, schedules, payments, found, units] = await Promise.all([
    TenancyAgreement.find({ companyId }).populate('propertyId', 'name addressLine1 city postcode').populate('unitId', 'unitName').lean(),
    RentSchedule.find({ companyId }).populate('propertyId', 'name').populate('unitId', 'unitName').lean(),
    RentPayment.find({ companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } })
      .populate('propertyId', 'name').populate('unitId', 'unitName').populate('receivingAccountId', 'name').lean(),
    Transaction.find({ companyId, status: 'POSTED', isDeleted: { $ne: true }, $and: [rentOnly, entriesOfType('INCOME')] })
      .select('transactionDate voucherNo narration amount direction gvKind propertyId unitId accountId')
      .populate('propertyId', 'name').populate('unitId', 'unitName').populate('accountId', 'name').lean(),
    Unit.find({ companyId, isActive: true }).select('propertyId').lean(),
  ]);
  // Rent taken away again by a JV counts as less rent received.
  const transactions = found.map((tx) => (gvSign(tx) < 0 ? { ...tx, amount: -tx.amount } : tx));
  const unitCounts = new Map();
  for (const u of units) unitCounts.set(idOf(u.propertyId), (unitCounts.get(idOf(u.propertyId)) || 0) + 1);
  const withReceipt = new Set(payments.map((p) => idOf(p.transactionId)));
  return {
    ...composeRentAccounts({ leases, schedules, payments, transactions, unitCounts, now }),
    bankOnlyReceipts: transactions.filter((tx) => !withReceipt.has(idOf(tx))),
  };
};

/** The tenant behind each rent receipt, as Map(transaction id -> name). Rent with no matching lease is left out. */
export const rentPayers = async (companyId, transactionIds) => {
  if (!transactionIds.length) return new Map();
  const [receipts, payments, leases, units, tenants] = await Promise.all([
    Transaction.find({ companyId, _id: { $in: transactionIds }, $and: [await rentTransactionCondition(companyId), entriesOfType('INCOME')] })
      .select('transactionDate propertyId unitId').lean(),
    RentPayment.find({ companyId, transactionId: { $in: transactionIds }, status: { $ne: 'VOID' }, isDeleted: { $ne: true } }).select('transactionId tenantId').lean(),
    TenancyAgreement.find({ companyId }).select('tenantId propertyId unitId startDate endDate status').lean(),
    Unit.find({ companyId, isActive: true }).select('propertyId').lean(),
    Tenant.find({ companyId }).select('fullName').lean(),
  ]);
  const unitCounts = new Map();
  for (const u of units) unitCounts.set(idOf(u.propertyId), (unitCounts.get(idOf(u.propertyId)) || 0) + 1);
  const names = new Map(tenants.map((t) => [idOf(t), t.fullName]));
  const paidBy = new Map(payments.filter((p) => p.tenantId).map((p) => [idOf(p.transactionId), idOf(p.tenantId)]));
  const payers = new Map();
  for (const tx of receipts) {
    const tenantId = paidBy.get(idOf(tx)) || idOf(findLeaseForReceipt(tx, leases, unitCounts.get(idOf(tx.propertyId)) || 0)?.tenantId);
    if (names.has(tenantId)) payers.set(idOf(tx), names.get(tenantId));
  }
  return payers;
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

/** Statement rows, totals and heading details for the given rent accounts. */
const buildStatement = (own, { periodStart, periodEnd }, now, names) => {
  const accounts = own.map((a) => ({ ...a, rows: a.rows.map((r) => ({ ...r, payee: names.get(a.tenantId) || '' })) }));
  const ledger = runRentAccounts(accounts, { periodStart, periodEnd });
  if (accounts.length > 1 && new Set(accounts.map((a) => placeName(a.property, a.unit))).size > 1) {
    for (const row of ledger.entries) row.description += ` (${row.unitName !== '-' ? row.unitName : row.propertyName})`;
  }
  const starts = accounts.map((a) => a.lease?.accountStartDate).filter(Boolean).map((d) => new Date(d));
  const accountStart = starts.length && starts.length === accounts.length ? new Date(Math.min(...starts)) : null;
  return {
    ...ledger,
    from: [periodStart, accountStart].filter(Boolean).sort((a, b) => b - a)[0] || ledger.entries[0]?.date || now,
    to: periodEnd && periodEnd < now ? periodEnd : now,
    tenantName: [...new Set(accounts.map((a) => names.get(a.tenantId)).filter(Boolean))].join(', '),
    properties: [...new Set(accounts.map((a) => addressOf(a.property, a.unit)))],
  };
};
const addressOf = (property, unit) => [...new Set([
  placeName(property, unit), ...(unit ? [] : [property?.addressLine1]), property?.city, property?.postcode,
].filter(Boolean))].join(', ');

/** Statement of account for one tenant: shared by the ledger screen and the PDF/Excel export. */
export const buildTenantLedger = async ({ companyId, tenant, periodStart, periodEnd }) => {
  const now = new Date();
  const { accounts } = await loadRentAccounts(companyId, now);
  const own = accounts.filter((a) => a.tenantId === String(tenant._id));
  const ledger = buildStatement(own, { periodStart, periodEnd }, now, new Map([[String(tenant._id), tenant.fullName]]));
  const address = [tenant.currentAddress, tenant.postcode].filter((part, i, all) => part && !(i === 1 && all[0]?.includes(part))).join(', ');
  return { ...ledger, statement: statementDetails({ ...ledger, tenantName: tenant.fullName }, address) };
};

/** Statement of account for one lease only, from its first rent until now. */
export const buildLeaseLedger = (account, tenantName, now) => {
  const ledger = buildStatement([account], { periodEnd: now }, now, new Map([[account.tenantId, tenantName]]));
  return { ...ledger, statement: statementDetails(ledger) };
};

/** The statement of every tenant from one read, and the rent of the period that has no lease. */
export const buildEveryTenantLedger = async ({ companyId, periodStart, periodEnd }) => {
  const now = new Date();
  const [{ accounts, unlinked }, tenants] = await Promise.all([
    loadRentAccounts(companyId, now),
    Tenant.find({ companyId }).select('fullName').lean(),
  ]);
  const names = new Map(tenants.map((t) => [String(t._id), t.fullName]));
  const loose = unlinked.filter((tx) => new Date(tx.transactionDate) >= periodStart && new Date(tx.transactionDate) <= periodEnd);
  return {
    ledgers: [...new Set(accounts.map((a) => a.tenantId))].map((tenantId) => ({
      ...buildStatement(accounts.filter((a) => a.tenantId === tenantId), { periodStart, periodEnd }, now, names),
      tenantId,
      name: names.get(tenantId) || 'Removed tenant',
    })),
    unlinked: { count: loose.length, total: round2(loose.reduce((sum, tx) => sum + tx.amount, 0)) },
  };
};

const statementDetails = (ledger, tenantAddress = '', note = '', leaseMissing = false) => ({
  tenantName: ledger.tenantName,
  tenantAddress,
  properties: ledger.properties,
  from: ledger.from,
  to: ledger.to,
  commission: ledger.totalCommission,
  note,
  leaseMissing, // some rent has no lease, so the balance is not what the tenant owes
});

/**
 * Statement of account for one property or unit: rent due, rent received from the bank and the balance.
 * Rent that has no lease is still shown as received; the note says why no rent due appears.
 */
export const buildPropertyRentLedger = async ({ companyId, entityId, periodStart, periodEnd }) => {
  const valid = entityId && mongoose.Types.ObjectId.isValid(entityId);
  const unit = valid ? await Unit.findOne({ _id: entityId, companyId }).lean() : null;
  const property = unit
    ? await Property.findOne({ _id: unit.propertyId, companyId }).lean()
    : valid && await Property.findOne({ _id: entityId, companyId }).lean();
  if (!property) return null;

  const now = new Date();
  const [{ accounts, unlinked }, unitCount, tenants] = await Promise.all([
    loadRentAccounts(companyId, now),
    Unit.countDocuments({ companyId, propertyId: property._id, isActive: true }),
    Tenant.find({ companyId }).select('fullName').lean(),
  ]);
  const belongs = (record) => idOf(record.propertyId ?? record.property) === idOf(property)
    && (!unit || unitCount <= 1 || idOf(record.unitId ?? record.unit) === idOf(unit));
  const own = accounts.filter((a) => belongs(a) && (a.rows.length || a.openingBalance));
  const loose = unlinked.filter(belongs);
  if (loose.length) {
    own.push({
      tenantId: '', property, unit, openingBalance: 0,
      rows: loose.map((tx) => ({
        ...receiptRow(tx, tx.transactionDate, monthOf(tx.transactionDate), tx.voucherNo, receiptText(tx), tx.amount, accountLabel(tx)),
        description: tx.gvKind ? receiptText(tx) : 'Payment', propertyName: tx.propertyId?.name || '-', unitName: tx.unitId?.unitName || '-',
      })).sort((a, b) => new Date(a.date) - new Date(b.date)),
    });
  }
  const names = new Map(tenants.map((t) => [String(t._id), t.fullName]));
  const ledger = buildStatement(own, { periodStart, periodEnd }, now, names);
  ledger.properties = [addressOf(property, unit)];
  const note = loose.length
    ? `${loose.length} payment${loose.length === 1 ? '' : 's'} (${formatGBP(loose.reduce((sum, tx) => sum + tx.amount, 0))}) ${loose.length === 1 ? 'has' : 'have'} no lease, so the rent due for ${loose.length === 1 ? 'it' : 'them'} is not included. Add the lease to see the real balance.`
    : own.length ? '' : 'No lease or rent has been entered for this property.';
  return { ...ledger, name: placeName(property, unit), statement: statementDetails(ledger, '', note, loose.length > 0) };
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
