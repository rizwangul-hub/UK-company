import Account from '../models/Account.js';
import CashFlowItem from '../models/CashFlowItem.js';
import CashFlowSettings from '../models/CashFlowSettings.js';
import Mortgage from '../models/Mortgage.js';
import Tenant from '../models/Tenant.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import Transaction from '../models/Transaction.js';
import { getCompanyById } from '../config/companies.js';
import { round2 } from './ledgerService.js';
import { rentTransactionCondition } from './ledgerScopes.js';
import { loadRentAccounts, runRentAccounts } from './rentAccountService.js';
import { allocateRent } from './rentBillService.js';

/**
 * Cash flow forecast: what must be paid and what should come in, date by date, and the balance after it.
 *
 * It starts from the bank balance at the close of a day. Everything dated up to that day is taken to be
 * in the balance already. Dates are 'YYYY-MM-DD' text throughout, so time zones cannot move them.
 */

const DAY = 86400000;
const EARLY_DAYS = 10; // rent received this close before its usual date is that rent, paid early
const LOOK_BACK_DAYS = 45;
const MAX_MONTHS = 12;
export const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const STEP = { MONTHLY: 1, QUARTERLY: 3 };
const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const sum = (values) => round2(values.reduce((total, value) => total + value, 0));

const time = (date) => Date.parse(`${date}T00:00:00Z`);
const text = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date, days) => text(time(date) + days * DAY);
const addMonths = (month, count) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + count, 1)).toISOString().slice(0, 7);
};
const monthsApart = (a, b) => {
  const [[y1, m1], [y2, m2]] = [a, b].map((month) => month.split('-').map(Number));
  return (y2 - y1) * 12 + m2 - m1;
};
const lastDayOf = (month) => addDays(`${addMonths(month, 1)}-01`, -1);
const dayInMonth = (month, day) => {
  const last = lastDayOf(month);
  return day >= Number(last.slice(8)) ? last : `${month}-${String(day).padStart(2, '0')}`;
};
export const ukToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// --- Working days in England ---------------------------------------------------------------------
const weekday = (date) => new Date(time(date)).getUTCDay(); // 0 = Sunday
const isWeekend = (date) => [0, 6].includes(weekday(date));
const easterSunday = (y) => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
};
const holidayCache = new Map();
export const bankHolidays = (year) => {
  if (holidayCache.has(year)) return holidayCache.get(year);
  const days = new Set();
  // A holiday on a weekend moves to the next free weekday.
  const add = (date) => {
    let on = date;
    while (isWeekend(on) || days.has(on)) on = addDays(on, 1);
    days.add(on);
  };
  const firstMonday = (month) => addDays(`${year}-${month}-01`, (8 - weekday(`${year}-${month}-01`)) % 7);
  const lastMonday = (month) => addDays(`${year}-${month}-31`, -((weekday(`${year}-${month}-31`) + 6) % 7));
  const easter = easterSunday(year);
  [`${year}-01-01`, addDays(easter, -2), addDays(easter, 1), firstMonday('05'), lastMonday('05'), lastMonday('08'), `${year}-12-25`, `${year}-12-26`].forEach(add);
  holidayCache.set(year, days);
  return days;
};
const isWorkingDay = (date) => !isWeekend(date) && !bankHolidays(Number(date.slice(0, 4))).has(date);
export const workingDay = (date, step = 1) => {
  let on = date;
  while (!isWorkingDay(on)) on = addDays(on, step);
  return on;
};
export const previousWorkingDay = (date) => workingDay(addDays(date, -1), -1);

// --- Dates of one item ---------------------------------------------------------------------------
/** Every date of an item between two months, with the day it reaches the bank and its amount. */
export const occurrencesOf = (item, fromMonth, toMonth, lateDays = 0) => {
  const normal = [];
  if (item.frequency === 'ONCE') {
    if (item.from) normal.push(item.from);
  } else {
    const step = STEP[item.frequency] || 1;
    const anchor = item.from ? item.from.slice(0, 7) : fromMonth;
    for (let month = fromMonth; month <= toMonth; month = addMonths(month, 1)) {
      if (monthsApart(anchor, month) % step) continue;
      const date = dayInMonth(month, item.day);
      if ((item.from && date < item.from) || (item.until && date > item.until)) continue;
      normal.push(date);
    }
  }
  return normal.map((date) => {
    const change = (item.changes || []).find((c) => c.date === date);
    const moved = item.type === 'Rent' ? addDays(date, lateDays) : date;
    return {
      normalDate: date,
      date: change?.newDate || workingDay(moved, item.nonWorkingDay === 'PREVIOUS' ? -1 : 1),
      amount: round2(change?.newAmount ?? item.amount),
      isChanged: Boolean(change),
    };
  });
};

/**
 * Take off rent that has already arrived, so an early payment is not expected a second time.
 * Receipts pay the oldest expected rent first. Returns what is still to come per normal date.
 */
export const matchReceipts = (item, receipts, balanceDate) => {
  const month = balanceDate.slice(0, 7);
  const first = addDays(balanceDate, -LOOK_BACK_DAYS);
  const expected = occurrencesOf(item, addMonths(month, -2), addMonths(month, 1))
    .filter((o) => o.normalDate >= first && o.normalDate <= addDays(balanceDate, EARLY_DAYS))
    .map((o) => ({ ...o, left: o.amount }));
  let money = expected.length
    ? sum(receipts.filter((r) => r.date >= addDays(expected[0].normalDate, -EARLY_DAYS) && r.date <= balanceDate).map((r) => r.amount)) : 0;
  for (const rent of expected) {
    const part = Math.min(money, rent.left);
    rent.left = round2(rent.left - part);
    money = round2(money - part);
  }
  return new Map(expected.map((o) => [o.normalDate, o.left]));
};

// --- The forecast --------------------------------------------------------------------------------
/** Work out the forecast from plain records. Kept free of the database so it can be tested exactly. */
export const composeCashFlow = ({ items, balance, balanceDate, to, cushion = 0, lateDays = 0, receipts = new Map() }) => {
  const startMonth = balanceDate.slice(0, 7);
  const events = [];
  const missed = new Map();
  const nextRent = new Map();
  for (const item of items.filter((i) => i.isIncluded !== false)) {
    const id = idOf(item);
    const stillToCome = item.direction === 'IN' && receipts.has(id) ? matchReceipts(item, receipts.get(id), balanceDate) : new Map();
    const late = [...stillToCome].filter(([date, left]) => date <= balanceDate && left > 0).map(([date, amount]) => ({ date, amount }));
    if (late.length) missed.set(id, late);
    for (const o of occurrencesOf(item, addMonths(startMonth, -2), to.slice(0, 7), lateDays)) {
      if (o.date <= balanceDate || o.date > to) continue;
      const amount = stillToCome.get(o.normalDate) ?? o.amount;
      events.push({
        itemId: id, name: item.name, type: item.type, direction: item.direction, isFlexible: item.direction === 'OUT' && Boolean(item.isFlexible),
        normalDate: o.normalDate, date: o.date, amount, planned: item.amount, isChanged: o.isChanged, received: round2(o.amount - amount),
      });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.direction.localeCompare(b.direction) * -1 || a.normalDate.localeCompare(b.normalDate));
  for (const e of events) if (e.direction === 'IN' && e.amount > 0 && !nextRent.has(e.itemId)) nextRent.set(e.itemId, { date: e.date, amount: e.amount });

  // Direct debits leave early and rent arrives later in the day, so payments come off first.
  const days = [];
  let closing = round2(balance);
  let closingAll = closing; // after the flexible payments as well
  for (const date of [...new Set(events.map((e) => e.date))]) {
    const own = events.filter((e) => e.date === date);
    const of = (test) => sum(own.filter(test).map((e) => e.amount));
    const moneyIn = of((e) => e.direction === 'IN');
    const mustPay = of((e) => e.direction === 'OUT' && !e.isFlexible);
    const flexible = of((e) => e.isFlexible);
    const opening = closing;
    const lowest = round2(opening - mustPay);
    const lowestAll = round2(closingAll - mustPay - flexible);
    closing = round2(lowest + moneyIn);
    closingAll = round2(lowestAll + moneyIn);
    const status = lowest < 0 ? 'SHORT' : !mustPay ? '' : lowest < cushion ? 'TIGHT' : 'OK';
    days.push({ date, opening, mustPay, flexible, moneyIn, lowest, closing, lowestAll, closingAll, status, events: own });
  }

  const payments = days.filter((d) => d.mustPay > 0).map((d) => ({
    moneyBy: previousWorkingDay(d.date), date: d.date, amount: d.mustPay, before: d.opening, left: d.lowest,
    extra: round2(Math.max(0, -d.lowest)), status: d.status, events: d.events.filter((e) => e.direction === 'OUT' && !e.isFlexible && e.amount > 0),
  }));
  const months = [];
  let atEnd = { closing: round2(balance), closingAll: round2(balance) };
  for (let month = addDays(balanceDate, 1).slice(0, 7); month <= to.slice(0, 7); month = addMonths(month, 1)) {
    const own = days.filter((d) => d.date.startsWith(month));
    atEnd = own.at(-1) || atEnd;
    months.push({
      month, mustPay: sum(own.map((d) => d.mustPay)), moneyIn: sum(own.map((d) => d.moneyIn)), flexible: sum(own.map((d) => d.flexible)),
      closing: atEnd.closing, closingAll: atEnd.closingAll, shortDays: own.filter((d) => d.status === 'SHORT').length,
    });
  }
  const lowestOf = (key) => days.reduce((low, d) => (!low || d[key] < low.amount ? { amount: d[key], date: d.date } : low), null);
  const lowest = lowestOf('lowest');
  const firstShort = days.find((d) => d.status === 'SHORT');
  return {
    days, payments, months, missed, nextRent,
    summary: {
      nextPayment: payments[0] ? { date: payments[0].date, amount: payments[0].amount } : null,
      lowest,
      lowestAll: lowestOf('lowestAll'),
      extraNeeded: lowest ? round2(Math.max(0, -lowest.amount)) : 0,
      extraBy: firstShort ? previousWorkingDay(firstShort.date) : null,
      firstShort: firstShort?.date || null,
      shortDays: days.filter((d) => d.status === 'SHORT').length,
      mustPay: sum(days.map((d) => d.mustPay)),
      moneyIn: sum(days.map((d) => d.moneyIn)),
    },
  };
};

/** The rent item a receipt or lease belongs to: its own unit first, then an item for the whole property. */
export const rentItemFor = (record, items) => {
  const here = items.filter((i) => i.direction === 'IN' && i.propertyId && idOf(i.propertyId) === idOf(record.propertyId ?? record.property));
  const unit = idOf(record.unitId ?? record.unit);
  return here.find((i) => i.unitId && idOf(i.unitId) === unit) || here.find((i) => !i.unitId) || (!unit && here.length === 1 ? here[0] : null);
};

/** Rent still owed now, biggest first, with the months it is for. */
const rentToCollect = ({ accounts, tenants, items, forecast, asAt }) => {
  const end = new Date(`${asAt}T23:59:59.999Z`);
  const byId = new Map(tenants.map((t) => [idOf(t), t]));
  const rows = [];
  const covered = new Set();
  for (const account of accounts) {
    const { lease } = account;
    if (!lease || new Date(lease.accountStartDate || lease.startDate) > end) continue;
    const item = rentItemFor(account, items);
    if (item) covered.add(idOf(item));
    const amount = runRentAccounts([account], { periodEnd: end }).closingBalance;
    if (amount <= 0) continue;
    const upToNow = account.rows.filter((r) => new Date(r.date) <= end);
    const paid = allocateRent({ ...account, rows: upToNow });
    const tenant = byId.get(account.tenantId);
    rows.push({
      place: account.unit?.unitName || account.property?.name || '-', tenant: tenant?.fullName || '-', phone: tenant?.phone || '', amount,
      unpaid: upToNow.filter((r) => r.transactionType === 'RENT_DUE' && r.charged - (paid.get(r.billingMonth) || 0) > 0.009)
        .map((r) => ({ due: new Date(r.date).toISOString().slice(0, 10), amount: round2(r.charged - (paid.get(r.billingMonth) || 0)) })),
      next: (item && forecast.nextRent.get(idOf(item))) || null, hasLease: true,
    });
  }
  // Without a lease, compare what usually comes in with what arrived.
  for (const item of items) {
    const late = forecast.missed.get(idOf(item));
    if (!late || covered.has(idOf(item))) continue;
    rows.push({
      place: item.name, tenant: '-', phone: '', amount: sum(late.map((l) => l.amount)), unpaid: late.map((l) => ({ due: l.date, amount: l.amount })),
      next: forecast.nextRent.get(idOf(item)) || null, hasLease: false,
    });
  }
  return rows.sort((a, b) => b.amount - a.amount);
};

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

/** Load a company's plan and records and work out its cash flow. */
export const buildCashFlow = async (companyId, { to: toMonth, lateDays: late = 0, now = new Date() } = {}) => {
  const today = ukToday(now);
  const month = toMonth || addMonths(today.slice(0, 7), 2);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest('The last month must look like 2027-03.');
  const ahead = monthsApart(today.slice(0, 7), month);
  if (ahead < 0) throw badRequest('Choose this month or a later one.');
  if (ahead > MAX_MONTHS) throw badRequest('Choose a month within the next 12 months.');
  const lateDays = Number(late) || 0;
  if (!Number.isInteger(lateDays) || lateDays < 0 || lateDays > 31) throw badRequest('Late days must be a whole number from 0 to 31.');

  const banks = await Account.find({ companyId, accountType: 'BANK', isActive: { $ne: false } }).select('currentBalance').lean();
  const bankIds = banks.map((a) => a._id);
  const posted = { companyId, isDeleted: { $ne: true }, status: 'POSTED' };
  const [items, saved, newest, tenants, rentCondition, { accounts }] = await Promise.all([
    CashFlowItem.find({ companyId }).populate('propertyId', 'name').populate('unitId', 'unitName').sort({ direction: -1, day: 1, name: 1 }).lean(),
    CashFlowSettings.findOne({ companyId }).lean(),
    Transaction.findOne({ ...posted, $or: [{ accountId: { $in: bankIds } }, { counterAccountId: { $in: bankIds } }], transactionDate: { $lt: new Date(time(today) + DAY) } })
      .sort({ transactionDate: -1 }).select('transactionDate').lean(),
    Tenant.find({ companyId }).select('fullName phone').lean(),
    rentTransactionCondition(companyId),
    loadRentAccounts(companyId, now),
  ]);

  const lastEntry = newest ? new Date(newest.transactionDate).toISOString().slice(0, 10) : null;
  const ledgerDate = lastEntry || addDays(today, -1);
  const useTyped = saved?.typedBalance != null && saved.typedBalanceDate >= ledgerDate;
  const balance = useTyped ? saved.typedBalance : sum(banks.map((a) => a.currentBalance || 0));
  const balanceDate = useTyped ? saved.typedBalanceDate : ledgerDate;

  const rentIn = await Transaction.find({
    ...posted, transactionType: 'INCOME', propertyId: { $ne: null }, $and: [rentCondition],
    transactionDate: { $gte: new Date(time(balanceDate) - (LOOK_BACK_DAYS + EARLY_DAYS) * DAY), $lt: new Date(time(balanceDate) + DAY) },
  }).select('transactionDate amount propertyId unitId').lean();
  const included = items.filter((i) => i.isIncluded);
  const receipts = new Map(included.filter((i) => i.direction === 'IN' && i.type === 'Rent' && i.propertyId).map((i) => [idOf(i), []]));
  for (const tx of rentIn) {
    const item = rentItemFor(tx, included);
    receipts.get(idOf(item))?.push({ date: new Date(tx.transactionDate).toISOString().slice(0, 10), amount: tx.amount });
  }

  const cushion = saved?.cushion ?? 2000;
  const to = lastDayOf(month);
  const { missed, nextRent, ...forecast } = composeCashFlow({ items, balance, balanceDate, to, cushion, lateDays, receipts });
  const collect = rentToCollect({ accounts, tenants, items: included, forecast: { missed, nextRent }, asAt: ledgerDate });
  const company = getCompanyById(companyId);
  return {
    companyId, companyName: company?.legalName || company?.name || 'PIXX Property',
    today, to, toMonth: month, lateDays, cushion,
    balance: round2(balance), balanceDate, balanceSource: useTyped ? 'TYPED' : 'LEDGER', lastEntry,
    entriesAreOld: monthsApart(balanceDate.slice(0, 7), today.slice(0, 7)) > 1 || time(today) - time(balanceDate) > 7 * DAY,
    ...forecast, collect, collectTotal: sum(collect.map((r) => r.amount)), collectAsAt: ledgerDate, items,
  };
};

/** Add a plan line for every running lease and mortgage that has none yet. Returns how many were added. */
export const addItemsFromRecords = async (companyId) => {
  const [items, leases, mortgages] = await Promise.all([
    CashFlowItem.find({ companyId }).lean(),
    TenancyAgreement.find({ companyId, status: { $in: ['ACTIVE', 'PERIODIC'] }, rentAmount: { $gt: 0 } })
      .populate('propertyId', 'name').populate('unitId', 'unitName').sort({ startDate: -1 }).lean(),
    Mortgage.find({ companyId, status: 'ACTIVE', expectedRepaymentAmount: { $gt: 0 } }).populate('propertyId', 'name').lean(),
  ]);
  const added = [];
  for (const lease of leases) {
    if (!lease.propertyId || !['MONTHLY', 'QUARTERLY', undefined].includes(lease.paymentFrequency) || rentItemFor(lease, [...items, ...added])) continue;
    const start = new Date(lease.startDate).toISOString().slice(0, 10);
    added.push({
      companyId, direction: 'IN', type: 'Rent', name: lease.unitId?.unitName || lease.propertyId.name,
      amount: round2(Math.max(0.01, lease.rentAmount - (lease.agentCommission || 0))), day: lease.rentDueDay || 1,
      frequency: lease.paymentFrequency || 'MONTHLY', from: start, propertyId: lease.propertyId._id, unitId: lease.unitId?._id || null,
      note: 'From the lease. Change the day if the rent usually arrives later.',
    });
  }
  const withMortgage = new Set(items.filter((i) => i.type === 'Mortgage').map((i) => idOf(i.propertyId)));
  for (const loan of mortgages) {
    if (!loan.propertyId || withMortgage.has(idOf(loan.propertyId))) continue;
    const next = loan.nextPaymentDueDate ? new Date(loan.nextPaymentDueDate).toISOString().slice(0, 10) : '';
    added.push({
      companyId, direction: 'OUT', type: 'Mortgage', name: loan.propertyId.name, amount: loan.expectedRepaymentAmount, day: next ? Number(next.slice(8)) : 1,
      frequency: loan.paymentFrequency || 'MONTHLY', from: loan.paymentFrequency === 'QUARTERLY' ? next || ukToday() : '', propertyId: loan.propertyId._id, payee: loan.lenderName,
      note: next ? 'From the mortgage record.' : 'From the mortgage record. It has no payment date, so please check the day.',
    });
  }
  if (added.length) await CashFlowItem.insertMany(added);
  return added.length;
};
