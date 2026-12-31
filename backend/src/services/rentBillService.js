import { loadRentAccounts } from './rentAccountService.js';
import { round2 } from './ledgerService.js';

/**
 * What each rent bill has really been paid, counting rent that came in through the bank statement.
 *
 * It is worked out each time bills are read and never saved, so deleting or correcting a bank
 * entry corrects the bill too. It only ever adds to the paid amount saved on a bill.
 */

const DAY = 86400000;
const EARLY_DAYS = 10; // rent this close to the next due date is that next rent, paid early
const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const monthOf = (date) => new Date(date).toISOString().slice(0, 7);

/**
 * Share a rent account's receipts between its months, as Map(billing month -> amount covered).
 * Each receipt pays the month it was recorded for, then the rent of its own period, then the
 * next rent when it is nearly due, then the oldest debt, then rent still to come.
 */
export const allocateRent = ({ openingBalance = 0, rows }) => {
  const charges = rows
    .filter((r) => r.transactionType === 'RENT_DUE' && r.charged > 0)
    .map((r) => ({ month: r.billingMonth, due: new Date(r.date).getTime(), left: r.charged, paid: 0 }))
    .sort((a, b) => a.due - b.due);
  let oldDebt = Math.max(0, openingBalance);

  const pay = (charge, money) => {
    const part = charge ? Math.min(money, charge.left) : 0;
    if (part > 0) {
      charge.left = round2(charge.left - part);
      charge.paid = round2(charge.paid + part);
    }
    return round2(money - part);
  };
  const payOldestFirst = (amount) => {
    const debtPart = Math.min(amount, oldDebt);
    oldDebt = round2(oldDebt - debtPart);
    return charges.reduce((money, charge) => pay(charge, money), round2(amount - debtPart));
  };

  // Commission kept by the agent settles part of its own month only.
  for (const r of rows.filter((row) => row.transactionType === 'AGENT_COMMISSION')) {
    pay(charges.find((c) => c.month === r.billingMonth), r.received);
  }
  if (openingBalance < 0) payOldestFirst(-openingBalance);

  const paidRows = rows.filter((r) => r.transactionType === 'RENT_PAID').sort((a, b) => new Date(a.date) - new Date(b.date));
  // Rent taken away again by a JV comes off the latest receipts.
  let back = -paidRows.reduce((sum, r) => sum + Math.min(0, r.received), 0);
  const receipts = paidRows.filter((r) => r.received > 0).reverse().map((r) => {
    const off = Math.min(back, r.received);
    back = round2(back - off);
    return { ...r, received: round2(r.received - off) };
  }).reverse();
  for (const receipt of receipts) {
    const date = new Date(receipt.date).getTime();
    let money = receipt.received;
    if (receipt.paidFor) money = pay(charges.find((c) => c.month === receipt.paidFor), money);
    money = pay(charges.filter((c) => c.due <= date).pop(), money);
    const next = charges.find((c) => c.due > date);
    if (next && next.due - date <= EARLY_DAYS * DAY) money = pay(next, money);
    payOldestFirst(money);
  }

  const covered = new Map();
  for (const c of charges) covered.set(c.month, round2((covered.get(c.month) || 0) + c.paid));
  return covered;
};

/** The bill with at least `covered` paid on it. A bill already showing that much is returned as it is. */
const withPaid = (bill, covered) => {
  const paidAmount = round2(Math.min(bill.expectedAmount || 0, covered || 0));
  if (paidAmount <= (bill.paidAmount || 0)) return bill;
  const outstandingAmount = round2(bill.expectedAmount - paidAmount);
  return { ...bill, paidAmount, outstandingAmount, status: outstandingAmount > 0 ? 'PARTIAL' : 'PAID' };
};

export const applyAccountsToBills = (bills, { accounts, unlinked, accountOf }) => {
  const allocations = new Map();
  const coveredBy = (account) => {
    if (!allocations.has(account)) allocations.set(account, allocateRent(account));
    return allocations.get(account);
  };
  const samePlace = (bill, record) => idOf(bill.propertyId) === idOf(record.propertyId ?? record.property)
    && idOf(bill.unitId) === idOf(record.unitId ?? record.unit);

  return bills.map((bill) => {
    if (bill.status === 'PAID') return bill;
    if (bill.tenantId) return withPaid(bill, coveredBy(accountOf(bill)).get(bill.billingMonth));
    // Billed to the property without naming a tenant: use its lease, or its rent of that month when it has none.
    const here = accounts.filter((a) => a.lease && samePlace(bill, a) && coveredBy(a).has(bill.billingMonth));
    if (here.length) return here.length === 1 ? withPaid(bill, coveredBy(here[0]).get(bill.billingMonth)) : bill;
    return withPaid(bill, unlinked
      .filter((tx) => samePlace(bill, tx) && monthOf(tx.transactionDate) === bill.billingMonth)
      .reduce((sum, tx) => round2(sum + tx.amount), 0));
  });
};

/** Plain (lean) rent bills of one or more companies, with bank rent counted as paid. */
export const withRentReceived = async (bills) => {
  const companies = [...new Set(bills.filter((b) => b.status !== 'PAID').map((b) => b.companyId))];
  if (!companies.length) return bills;
  const byCompany = new Map(await Promise.all(companies.map(async (id) => {
    const own = bills.filter((b) => b.companyId === id);
    return [id, new Map(applyAccountsToBills(own, await loadRentAccounts(id)).map((b) => [idOf(b), b]))];
  })));
  return bills.map((b) => byCompany.get(b.companyId)?.get(idOf(b)) || b);
};

export const isUnpaid = (bill) => bill.status !== 'PAID';
