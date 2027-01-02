import Account from '../models/Account.js';
import Mortgage from '../models/Mortgage.js';
import MortgagePayment from '../models/MortgagePayment.js';
import Property from '../models/Property.js';
import Transaction from '../models/Transaction.js';
import Unit from '../models/Unit.js';
import { getCompanyById } from '../config/companies.js';
import { readPeriod } from './expenseLedgerService.js';
import { accountTypeName, isCard } from '../utils/accountTypes.js';
import { accountMovement, round2 } from './ledgerService.js';
import { calculateProfitAndLoss } from './profitLossService.js';
import { buildEveryTenantLedger } from './rentAccountService.js';
import { buildLedgerReportData } from './reportExportService.js';
import { friendlyText } from './reportPresentation.js';

const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const text = (value) => (value && value !== '-' ? String(value).trim() : '');
const byName = (a, b) => a.name.localeCompare(b.name, 'en-GB', { numeric: true, sensitivity: 'base' });
const sum = (values) => round2(values.reduce((total, value) => total + (value || 0), 0));

// A column: type 'date', 'text' or 'money'. role: 'plus' and 'minus' move the balance, 'balance' is the running figure.
const date = { label: 'Date', type: 'date', width: 60 };
const voucher = { label: 'Voucher', type: 'text', width: 106 };
const details = { label: 'Details', type: 'text', width: 200 };
const property = { label: 'Property', type: 'text', width: 125 };
const head = { label: 'Head', type: 'text', width: 135 };
const account = { label: 'Account', type: 'text', width: 112 };
const money = (label, role, width = 70) => ({ label, type: 'money', role, width });

export const columnsFor = { date, voucher, details, head, account, money };

/** One ledger: the balance is worked out here from its rows, so every ledger adds up the same way. */
export const makeLedger = (columns, { id, name, note = '', start = 0, showStart = false, figure = 'Total', rows }) => {
  const at = (role) => columns.findIndex((column) => column.role === role);
  const [plus, minus, balance] = [at('plus'), at('minus'), at('balance')];
  let running = round2(start);
  const done = rows.map(({ entryId, cells }) => {
    running = round2(running + (plus < 0 ? 0 : cells[plus] || 0) - (minus < 0 ? 0 : cells[minus] || 0));
    return { id: entryId || null, cells: balance < 0 ? cells : [...cells, running] };
  });
  return {
    id, name, note, start: showStart ? round2(start) : null, rows: done, count: done.length,
    totals: columns.map((column, i) => (column.type === 'money' && column.role !== 'balance' ? sum(done.map((row) => row.cells[i])) : null)),
    end: running, figure,
  };
};

const group = (key, name, note, columns, ledgers, total = null) => ({ key, name, note, columns, ledgers: ledgers.map((ledger) => makeLedger(columns, ledger)), total });

const groupRows = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return [...groups];
};

/**
 * Every ledger of a company for one period, put together from plain records so it can be tested exactly.
 * entries: the complete ledger. links: Map(entry id -> its account, property, unit and mortgage).
 */
export const composeAllLedgers = ({ companyId, from, to, pnl, entries, links, accounts, earlier, properties, units, mortgages, mortgagePayments, rent }) => {
  const linkOf = (entry) => links.get(idOf(entry)) || {};
  const base = (entry) => [entry.date, text(entry.voucherNo), text(friendlyText(entry.narration)) || text(entry.reference)];
  const placeOf = (entry) => [...new Set([text(entry.propertyName), text(entry.unitName)].filter(Boolean))].join(', ');
  // The short name of the head, so that a line of a ledger stays one line: "Rent", not "Income · Rent".
  const headOf = (entry) => {
    const name = text(entry.subHead);
    if (!name || entry.transactionType === 'MORTGAGE_PAYMENT') return text(entry.categoryName);
    return /^interest/i.test(entry.head) && !/interest/i.test(name) ? `Interest: ${name}` : name;
  };

  // 1. Bank and cash
  const accountColumns = [date, voucher, details, property, head, money('Debit', 'plus'), money('Credit', 'minus'), money('Balance', 'balance', 78)];
  const accountLedgers = accounts.map((acc) => {
    const own = entries.map((entry) => [entry, accountMovement(linkOf(entry), acc._id)]).filter(([, moved]) => moved);
    return {
      id: `account:${idOf(acc)}`,
      name: acc.name,
      note: [isCard(acc) ? 'Credit card: a minus balance is money owed' : accountTypeName(acc), text(acc.bankName)].filter(Boolean).join(' | '),
      start: (acc.openingBalance || 0) + sum(earlier.map((tx) => accountMovement(tx, acc._id))),
      showStart: true,
      figure: 'Closing balance',
      isActive: acc.isActive !== false,
      rows: own.map(([entry, moved]) => ({ entryId: idOf(entry), cells: [...base(entry), placeOf(entry), headOf(entry), moved > 0 ? round2(moved) : 0, moved < 0 ? round2(-moved) : 0] })),
    };
  }).filter((acc) => acc.isActive || acc.rows.length || round2(acc.start)).sort(byName);

  // 2. Income and expenses: the same entries and amounts as the profit and loss
  const incomeColumns = [date, voucher, details, property, account, money('Debit', 'minus'), money('Credit', 'plus'), money('Balance', 'balance', 78)];
  const expenseColumns = [date, voucher, details, property, account, money('Debit', 'plus'), money('Credit', 'minus'), money('Balance', 'balance', 78)];
  const pnlRow = (isIncome) => (tx) => ({
    entryId: idOf(tx),
    cells: [
      tx.date, text(tx.voucherNo), text(friendlyText(tx.narration)) || text(tx.reference), text(tx.propertyName), text(tx.accountName),
      isIncome ? 0 : tx.pnlAmount, isIncome ? tx.pnlAmount : 0,
    ],
  });
  const pnlLedgers = (key, note = '', prefix = '') => (pnl.breakdown[key] || []).map((item) => ({
    id: `${key}:${item.category}`, name: prefix + item.category, note, rows: item.transactions.map(pnlRow(key === 'income')),
  })).sort(byName);

  // 3. Money that is not income or a cost
  const otherColumns = [date, voucher, details, property, account, money('Debit', 'minus'), money('Credit', 'plus'), money('Balance', 'balance', 78)];
  // The loan heads are also of the type TRANSFER, but only an entry with a second account of our own is a transfer.
  const isOwnTransfer = (tx) => tx.classification === 'EXCLUDED_TRANSFER' && Boolean(linkOf(tx).counterAccountId);
  const otherRow = (tx) => {
    const isTransfer = isOwnTransfer(tx);
    return { entryId: idOf(tx), cells: [tx.date, text(tx.voucherNo), text(friendlyText(tx.narration)) || text(tx.reference), text(tx.propertyName), text(tx.accountName),
      isTransfer || tx.direction !== 'IN' ? tx.amount : 0, isTransfer || tx.direction === 'IN' ? tx.amount : 0] };
  };
  const headName = (tx) => {
    if (tx.reason === 'Mortgage principal repayment') return 'Mortgage capital repaid';
    if (isOwnTransfer(tx)) return 'Transfers between own accounts';
    return [...new Set([tx.head, tx.subHead].map(text).filter(Boolean))].join(' - ') || text(tx.categoryName) || 'Other';
  };
  const byDate = (a, b) => new Date(a.date) - new Date(b.date);
  const otherLedgers = groupRows((pnl.breakdown.excluded || []).flatMap((item) => item.transactions), headName)
    .map(([name, list]) => ({ id: `other:${name}`, name, figure: 'Received less paid', rows: list.sort(byDate).map(otherRow) })).sort(byName);
  if (pnl.unclassifiedList?.length) {
    otherLedgers.push({ id: 'other:none', name: 'No head yet (please choose one)', figure: 'Received less paid', rows: pnl.unclassifiedList.map(otherRow) });
  }

  // 4. Properties: one ledger for each unit, and one for costs of the whole building
  const unitsOf = new Map(groupRows(units, (unit) => idOf(unit.propertyId)));
  const unitById = new Map(units.map((unit) => [idOf(unit), unit]));
  const propertyById = new Map(properties.map((one) => [idOf(one), one]));
  const propertyNameOf = (entry) => {
    const link = linkOf(entry);
    const unit = unitById.get(idOf(link.unitId));
    const building = propertyById.get(idOf(link.propertyId) || idOf(unit?.propertyId));
    if (!building) return '';
    if ((unitsOf.get(idOf(building)) || []).length < 2) return building.name;
    return `${building.name}: ${unit ? unit.unitName : 'whole building'}`;
  };
  const propertyColumns = [date, voucher, details, { label: 'Tenant', type: 'text', width: 110 }, head, money('Credit', 'plus'), money('Debit', 'minus'), money('Balance', 'balance', 78)];
  const propertyRow = (entry) => ({ entryId: idOf(entry), cells: [...base(entry), text(entry.tenantName), headOf(entry), entry.moneyIn, entry.moneyOut] });
  const propertyLedgers = groupRows(entries.filter(propertyNameOf), propertyNameOf)
    .map(([name, list]) => ({ id: `property:${name}`, name, figure: 'Received less paid', rows: list.map(propertyRow) })).sort(byName);
  const general = entries.filter((entry) => !propertyNameOf(entry));
  if (general.length) propertyLedgers.push({ id: 'property:none', name: 'No property (company as a whole)', figure: 'Received less paid', rows: general.map(propertyRow) });

  // 5. Tenants
  const tenantColumns = [date, voucher, { ...details, width: 260 }, property, money('Debit', 'plus'), money('Credit', 'minus', 76), money('Balance', 'balance', 78)];
  const rentRow = (row) => ({ entryId: idOf(row.transactionId), cells: [row.date, text(row.voucherNo), text(row.description || row.detail), text(row.unitName) || text(row.propertyName), row.charged, row.received] });
  const tenantLedgers = rent.ledgers.filter((ledger) => ledger.entries.length || ledger.openingBalance).map((ledger) => ({
    id: `tenant:${ledger.tenantId}`, name: ledger.name, note: ledger.properties.join('; '), start: ledger.openingBalance, showStart: true, figure: 'Owed by the tenant', rows: ledger.entries.map(rentRow),
  })).sort(byName);

  // 6. Mortgages: the debt is worked back from the balance saved today
  const mortgageColumns = [date, voucher, details, money('Interest'), money('Capital', 'minus'), money('Fees'), money('Total paid'), money('Debt left', 'balance', 82)];
  const mortgageLedgers = mortgages.map((mortgage) => {
    const paid = entries.filter((entry) => idOf(linkOf(entry).mortgageId) === idOf(mortgage));
    const place = propertyById.get(idOf(mortgage.propertyId))?.name;
    return {
      id: `mortgage:${idOf(mortgage)}`,
      name: [place, mortgage.lenderName].filter(Boolean).join(': '),
      note: [text(mortgage.accountReference) && `Reference ${mortgage.accountReference}`, mortgage.interestRate ? `Rate ${mortgage.interestRate}%` : '', !paid.length && 'No payment is linked to this mortgage in this period. Its interest is under Expenses.'].filter(Boolean).join(' | '),
      start: (mortgage.outstandingPrincipalBalance || 0) + sum(mortgagePayments.filter((p) => idOf(p.mortgageId) === idOf(mortgage)).map((p) => p.principalAmount)),
      showStart: true,
      figure: 'Debt left',
      rows: paid.map((entry) => ({ entryId: idOf(entry), cells: [...base(entry), entry.interestComponent, entry.principalComponent, entry.feeComponent, entry.moneyOut] })),
    };
  }).sort(byName);

  const allColumns = [date, voucher, details, property, head, account, money('Debit', 'minus'), money('Credit', 'plus')];
  const s = pnl.summary;
  const line = (label, amount, style = '') => ({ label, amount, style });
  const items = (key) => [...(pnl.breakdown[key] || [])].sort((a, b) => a.category.localeCompare(b.category)).map((item) => line(item.category, item.total));
  const profitAndLoss = [
    line('Income', null, 'heading'), ...items('income'), line('Total income', s.totalIncome, 'total'),
    line('Running costs', null, 'heading'), ...items('operatingExpenses'), line('Total running costs', s.operatingExpenses, 'total'),
    line('Mortgage and loan interest', null, 'heading'), ...items('financeCosts'), line('Total interest', s.financeCosts, 'total'),
    line('Profit before tax', s.profitBeforeTax, 'total'), line('Corporation Tax paid', s.corporationTax || 0), line('Profit after tax', s.netResult, 'total'),
  ];

  const groups = [
    group('accounts', 'Bank and Cash', 'Money in and out of each account, with its real balance.', accountColumns, accountLedgers,
      accounts.some(isCard) ? 'Bank and cash less credit cards owed' : 'Money in all accounts'),
    group('income', 'Income', 'The same amounts as in the profit and loss.', incomeColumns, pnlLedgers('income'), 'Total income'),
    group('expenses', 'Expenses', 'Running costs, interest and Corporation Tax, with the same amounts as in the profit and loss.', expenseColumns,
      [...pnlLedgers('operatingExpenses', 'Running cost'), ...pnlLedgers('financeCosts', 'Mortgage and loan interest', 'Interest: '), ...pnlLedgers('corporationTax', 'Corporation Tax')], 'Total expenses'),
    group('other', 'Loans and Deposits', 'Loans, tenant deposits, property purchases and transfers. They are not income or a cost, so they are not in the profit and loss.', otherColumns, otherLedgers, 'Balance'),
    group('properties', 'Properties', 'Debit and credit entries for each property.', propertyColumns, propertyLedgers, 'Balance'),
    group('tenants', 'Tenants', `Rent due (Debit), rent paid (Credit) and what each tenant owes. A minus is money the tenant has paid in advance.${rent.unlinked.count ? ` ${rent.unlinked.count} rent receipts (£${rent.unlinked.total.toLocaleString('en-GB', { minimumFractionDigits: 2 })}) have no lease, so they are under Income and Properties only.` : ''}`, tenantColumns, tenantLedgers, 'Owed by all tenants'),
    group('mortgages', 'Mortgages', 'Payments linked to each mortgage and the debt left.', mortgageColumns, mortgageLedgers, 'Debt left on all mortgages'),
    group('all', 'All Transactions', 'Every entry of the period in date order. A transfer between own accounts has no debit or credit movement.', allColumns, entries.length ? [{
      id: 'all', name: 'All Transactions', figure: 'Balance',
      rows: entries.map((entry) => ({ entryId: idOf(entry), cells: [...base(entry), placeOf(entry), headOf(entry), text(entry.accountName), entry.moneyOut, entry.moneyIn] })),
    }] : []),
  ].map((one) => ({ ...one, total: one.total && { label: one.total, amount: sum(one.ledgers.map((ledger) => ledger.end)) } }));

  return {
    companyId, companyName: getCompanyById(companyId)?.legalName || companyId, from, to, profitAndLoss, groups,
    count: groups.reduce((total, one) => total + one.ledgers.length, 0), entryCount: entries.length,
  };
};

/** Reads everything once and builds all the ledgers from it: from and to are days, both included. */
export async function buildAllLedgers(companyId, query = {}) {
  const { from, to } = readPeriod(query);
  const periodStart = new Date(`${from}T00:00:00.000Z`);
  const periodEnd = new Date(`${to}T23:59:59.999Z`);
  const posted = { companyId, status: 'POSTED', isDeleted: { $ne: true } };
  const linkFields = 'accountId counterAccountId direction amount propertyId unitId mortgageId';
  const [pnl, complete, linked, earlier, accounts, properties, units, mortgages, mortgagePayments, rent] = await Promise.all([
    calculateProfitAndLoss({ companyId, datePreset: 'CUSTOM', startDate: from, endDate: to, includeComparison: false }),
    buildLedgerReportData({ companyId, scope: 'COMPLETE', datePreset: 'CUSTOM', startDate: from, endDate: to }),
    Transaction.find({ ...posted, transactionDate: { $gte: periodStart, $lte: periodEnd } }).select(linkFields).lean(),
    Transaction.find({ ...posted, transactionDate: { $lt: periodStart } }).select('accountId counterAccountId direction amount').lean(),
    Account.find({ companyId }).select('name bankName accountType openingBalance isActive').lean(),
    Property.find({ companyId }).select('name').lean(),
    Unit.find({ companyId, isActive: true }).select('unitName propertyId').lean(),
    Mortgage.find({ companyId }).select('propertyId lenderName accountReference interestRate outstandingPrincipalBalance').lean(),
    MortgagePayment.find({ companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true }, paymentDate: { $gte: periodStart } }).select('mortgageId principalAmount').lean(),
    buildEveryTenantLedger({ companyId, periodStart, periodEnd }),
  ]);
  return composeAllLedgers({
    companyId, from, to, pnl, entries: complete.entries, links: new Map(linked.map((tx) => [idOf(tx), tx])),
    accounts, earlier, properties, units, mortgages, mortgagePayments, rent,
  });
}
