import Account from '../models/Account.js';
import '../models/Category.js';
import Mortgage from '../models/Mortgage.js';
import MortgagePayment from '../models/MortgagePayment.js';
import Property from '../models/Property.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import Transaction from '../models/Transaction.js';
import Unit from '../models/Unit.js';
import { getCompanyById } from '../config/companies.js';
import { isCapitalHead } from '../utils/capitalHeads.js';
import { isCard } from '../utils/accountTypes.js';
import { accountMovement, round2 } from './ledgerService.js';
import { rentReceiptTransactionIds } from './ledgerScopes.js';
import { loadRentAccounts, runRentAccounts } from './rentAccountService.js';
import { allocateRent } from './rentBillService.js';
import { shortMonth } from './reportPresentation.js';

/**
 * Monthly reports for the owner: Summary, Profit and Loss, Balance Sheet, Rent Receipts and
 * Interest Payments, month by month, on a bank (cash) basis.
 *
 * Every movement of money is given exactly one line, either in the profit and loss or on the
 * balance sheet, so the two always agree. The screen, PDF and Excel all show the same tables.
 */

const MAX_MONTHS = 12;
const NO_UNIT = 'No unit chosen';
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const monthOf = (date) => new Date(date).toISOString().slice(0, 7);
const monthNumber = (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
const addMonths = (month, count) => {
  const n = monthNumber(month) + count;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
};
const sum = (values) => round2(values.reduce((total, value) => total + (value || 0), 0));

/** The 12-month year, counted from the first entry, that contains today. */
export const reportYear = ({ firstMonth, now = new Date() }) => {
  const current = monthOf(now);
  const base = firstMonth && firstMonth <= current ? firstMonth : current;
  const from = addMonths(base, Math.floor((monthNumber(current) - monthNumber(base)) / 12) * 12);
  return { from, to: addMonths(from, MAX_MONTHS - 1) };
};

/** The months to show. Without a choice: the current month. */
export const resolveMonths = ({ from, to, now = new Date() }) => {
  for (const month of [from, to]) {
    if (month && !MONTH.test(month)) throw Object.assign(new Error('Months must look like 2026-02.'), { statusCode: 400 });
  }
  const start = from || (to ? addMonths(to, 1 - MAX_MONTHS) : monthOf(now));
  const end = to || (from ? addMonths(start, MAX_MONTHS - 1) : start);
  const count = monthNumber(end) - monthNumber(start) + 1;
  if (count < 1) throw Object.assign(new Error('The last month must not be before the first month.'), { statusCode: 400 });
  if (count > MAX_MONTHS) throw Object.assign(new Error('Choose 12 months or fewer.'), { statusCode: 400 });
  return Array.from({ length: count }, (_, i) => addMonths(start, i));
};

const RENT = 'Rental income';
const MORTGAGE_LOANS = 'Mortgage loans';
const NOT_CATEGORISED = 'Not categorised yet (please review)';

const EXPENSE_LINES = [
  [/repair|mainten/i, 'Property repairs & maintenance'],
  [/insurance/i, 'Insurance'],
  [/council|business rate|lbbd|ground rent/i, 'Council tax, rates & ground rent'],
  [/utilit|energy|electric|\bgas\b|\bwater\b/i, 'Utilities (energy)'],
  [/legal|solicitor|architect|building control/i, 'Legal & professional fees'],
  [/subscription|software|nrla/i, 'Software & subscriptions'],
  [/storage/i, 'Storage'],
  [/alarm|security/i, 'Security & alarm'],
  [/bank (charge|fee)/i, 'Bank charges'],
  [/property expense/i, 'Other property expenses'],
];
const isGeneral = (name) => /^(|admin expenses?|general|other|others|expenses?|miscellaneous)$/i.test(name);

const expenseLine = (subHead, narration) => {
  const text = isGeneral(subHead) ? narration : subHead;
  return EXPENSE_LINES.find(([pattern]) => pattern.test(text))?.[1] || (isGeneral(subHead) ? 'Other expenses' : subHead);
};

const loanLine = (subHead, narration) => {
  if (!/^(loans?|intra company loan|inter company loan|)$/i.test(subHead)) return subHead;
  // One shared sub-head holds several lenders, so show who each amount belongs to.
  const company = /([\w&'.-]+(?: [\w&'.-]+){0,4} (?:ltd|limited))\b/i.exec(narration)?.[1];
  if (company) return company;
  return narration && narration.length <= 40 ? narration : 'Other loans';
};

/**
 * Where one entry belongs. Returns [{ section, line, cash }], where cash is money in (+) or out (-).
 * Sections: income, expense, finance, tax (profit and loss); asset, liability, equity (balance sheet).
 */
export const linesFor = (tx, { mortgageSplits = new Map(), rentReceiptIds = new Set() } = {}) => {
  // Moving money between the company's own accounts changes nothing it owns or owes.
  if (tx.counterAccountId) return [];
  const cash = round2(tx.direction === 'IN' ? tx.amount : -tx.amount);
  const one = (section, line) => [{ section, line, cash }];
  const head = String(tx.headId?.name || tx.head || '').trim();
  const subHead = String(tx.subHeadId?.name || tx.subHead || tx.categoryId?.name || '').trim();
  const narration = String(tx.narration || '').trim();
  const type = tx.subHeadId?.type || tx.categoryId?.type || tx.headId?.type || '';
  const names = `${head} | ${subHead}`;

  switch (tx.accountingClassification) {
    case 'INCOME': return one('income', /^rent$/i.test(subHead) ? RENT : subHead || 'Other income');
    case 'OPERATING_EXPENSE': return one('expense', expenseLine(subHead, narration));
    case 'FINANCE_COST': return one('finance', 'Mortgage interest');
    case 'CAPITAL_EXPENDITURE': return one('asset', 'Property purchases');
    case 'LIABILITY_LOAN': return one('liability', loanLine(subHead, narration));
    case 'OWNER_EQUITY': return one('equity', subHead || 'Owner money in and drawings');
    case 'INTERNAL_TRANSFER':
    case 'EXCLUDED_FROM_PNL': return one('liability', subHead || 'Other balance sheet items');
    case 'NEEDS_REVIEW': return one('liability', NOT_CATEGORISED);
    default:
  }

  const split = mortgageSplits.get(idOf(tx));
  if (split) {
    const sign = Math.sign(cash);
    const parts = [
      { section: 'expense', line: 'Mortgage fees', cash: sign * round2(split.feeAmount || 0) },
      { section: 'liability', line: MORTGAGE_LOANS, cash: sign * round2(split.principalAmount || 0) },
    ].filter((part) => part.cash);
    // Interest is whatever is left, so the parts always add up to the money that left the bank.
    const interest = round2(cash - sum(parts.map((part) => part.cash)));
    return interest ? [{ section: 'finance', line: 'Mortgage interest', cash: interest }, ...parts] : parts;
  }

  // A tenant's deposit is owed back to the tenant, so it is never income or a cost.
  if (/\bdeposits? held\b/i.test(subHead)) return one('liability', subHead);
  // Reserves belong to the owners: nobody has to be paid back.
  if (isCapitalHead(tx)) return one('equity', subHead || head || 'Capital and reserves');
  const isRentalHead = (tx.subHeadId || tx.categoryId)?.isRentalHead && (!subHead || !tx.subHeadId || /rent/i.test(subHead));
  if (/^rent$/i.test(subHead) || rentReceiptIds.has(idOf(tx)) || (isRentalHead && !/refund|energy/i.test(subHead))) return one('income', RENT);
  if (/^income$/i.test(head) || type === 'INCOME') {
    return one('income', /refund|energy/i.test(subHead) ? 'Refunds received' : subHead && !/^income$/i.test(subHead) ? subHead : 'Other income');
  }
  if (/corporation tax/i.test(subHead)) return one('tax', 'Corporation tax');
  if (/property purchase|auction deposit|\balsop\b/i.test(names) || type === 'CAPITAL_EXPENDITURE' || tx.transactionType === 'CAPITAL_ADJUSTMENT') {
    return one('asset', 'Property purchases');
  }
  if (/remortgage/i.test(names)) return one('liability', MORTGAGE_LOANS);
  if (/interest/i.test(names) || type === 'FINANCE_COST' || tx.transactionType === 'MORTGAGE_PAYMENT') return one('finance', 'Mortgage interest');
  if (/cash withdrawal/i.test(names)) return one('liability', 'Cash withdrawals (drawings)');
  if (/\bloans?\b|saving|borrowing/i.test(names) || type === 'LIABILITY_LOAN') return one('liability', loanLine(subHead, narration));
  if (/expense/i.test(head) || type === 'OPERATING_EXPENSE') return one('expense', expenseLine(subHead, narration));
  return one('liability', NOT_CATEGORISED);
};

/**
 * Work out every table from plain records. Kept free of the database so it can be tested exactly.
 *
 * A table is { id, title, note, columns, rows }. Columns: { label, type: text|money|number, sumOf }.
 * Rows: { style, cells, sumRows | addRows }; those last keys let Excel use live formulas.
 */
export const composeMonthlyReport = ({
  companyId, companyName, months, transactions, accounts, properties = [], units = [], leases = [], mortgages = [],
  mortgagePayments = [], rentReceiptIds = new Set(), rentOwed = new Map(), now = new Date(),
}) => {
  const position = new Map(months.map((month, i) => [month, i]));
  const firstMonth = months[0];
  const oneMonth = months.length === 1;
  const lastMonth = months.at(-1);
  const blank = () => months.map(() => 0);
  const mortgageSplits = new Map(mortgagePayments.filter((p) => p.transactionId).map((p) => [idOf(p.transactionId), p]));

  const sections = Object.fromEntries(['income', 'expense', 'finance', 'tax', 'asset', 'liability', 'equity'].map((s) => [s, new Map()]));
  const mapping = new Map();
  const rentRows = [];
  const interestRows = [];
  let needsReview = 0;

  for (const tx of transactions) {
    const month = monthOf(tx.transactionDate);
    if (month > lastMonth) continue;
    const at = position.get(month);
    for (const { section, line, cash } of linesFor(tx, { mortgageSplits, rentReceiptIds })) {
      // Costs and assets are shown as positive figures when money goes out.
      const amount = ['income', 'liability', 'equity'].includes(section) ? cash : -cash;
      if (!sections[section].has(line)) sections[section].set(line, { opening: 0, values: blank() });
      const target = sections[section].get(line);
      if (at === undefined) { target.opening += amount; continue; }
      target.values[at] += amount;
      if (line === NOT_CATEGORISED) needsReview += 1;
      if (line === RENT) rentRows.push({ tx, at, amount });
      if (section === 'finance') interestRows.push({ tx, at, amount });
      const names = [tx.headId?.name || tx.head || 'No head', tx.subHeadId?.name || tx.subHead || tx.categoryId?.name || '-'];
      const key = [...names, section, line].join('|');
      if (!mapping.has(key)) mapping.set(key, { names, section, line, count: 0, total: 0 });
      const entry = mapping.get(key);
      entry.count += 1;
      entry.total += cash;
    }
  }

  const monthColumns = months.map((month) => ({ label: shortMonth(month), type: 'money' }));
  const withMonths = (before, after = []) => {
    const start = before.length;
    return [...before, ...monthColumns, { label: 'Total', type: 'money', sumOf: [start, start + months.length - 1] }, ...after];
  };
  const linesOf = (section) => [...sections[section]].map(([label, data]) => ({ label, opening: round2(data.opening), values: data.values.map(round2) }));
  const largestFirst = (a, b) => Math.abs(sum(b.values)) - Math.abs(sum(a.values));
  const monthlyRow = (label, values, extra = {}) => ({ style: 'line', cells: [label, ...values, sum(values)], ...extra });

  // --- Profit and loss -------------------------------------------------------------------------
  const pnl = [];
  const add = (row) => pnl.push(row) - 1;
  const heading = (label) => ({ style: 'heading', cells: [label] });
  const totalOf = (label, first, style = 'total') => {
    const rows = pnl.slice(first);
    const values = months.map((_, i) => sum(rows.map((row) => row.cells[i + 1])));
    return add(monthlyRow(label, values, { style, sumRows: rows.length ? [first, pnl.length - 1] : null }));
  };
  const difference = (label, a, b, style = 'total') =>
    add(monthlyRow(label, months.map((_, i) => round2(pnl[a].cells[i + 1] - pnl[b].cells[i + 1])), { style, addRows: [[1, a], [-1, b]] }));
  const block = (title, lines, totalLabel) => {
    const first = add(heading(title)) + 1;
    for (const { label, values } of lines) if (values.some(Boolean)) add(monthlyRow(label, values));
    return totalOf(totalLabel, first);
  };
  const income = linesOf('income').sort((a, b) => (b.label === RENT) - (a.label === RENT) || largestFirst(a, b));
  if (!income.some((line) => line.label === RENT)) income.unshift({ label: RENT, values: blank() });
  const totalIncome = block('INCOME', income, 'TOTAL INCOME');
  const totalExpenses = block('OPERATING EXPENSES', linesOf('expense').sort(largestFirst), 'TOTAL OPERATING EXPENSES');
  const operatingProfit = difference('OPERATING PROFIT', totalIncome, totalExpenses);
  add(heading('MORTGAGE INTEREST AND TAX'));
  const only = (section) => months.map((_, i) => sum(linesOf(section).map((line) => line.values[i])));
  const interestLine = add(monthlyRow('Mortgage interest', only('finance')));
  const beforeTax = difference('PROFIT BEFORE TAX', operatingProfit, interestLine);
  const taxLine = add(monthlyRow('Corporation tax paid', only('tax')));
  const afterTax = difference('PROFIT AFTER TAX', beforeTax, taxLine, 'grand');
  const figure = (row) => pnl[row].cells.at(-1);

  // --- Balance sheet ---------------------------------------------------------------------------
  const movedIn = (list, keep) => sum(list.map((account) =>
    transactions.reduce((total, tx) => (keep(monthOf(tx.transactionDate)) ? total + accountMovement(tx, account._id) : total), 0)));
  const openingOf = (list) => round2(sum(list.map((a) => a.openingBalance)) + movedIn(list, (month) => month < firstMonth));
  const inPeriod = (month) => month >= firstMonth && month <= lastMonth;
  const held = accounts.filter((account) => !isCard(account));
  const openingCash = openingOf(held);
  const cashMovement = movedIn(held, inPeriod);
  // A credit card is money owed, so it stands with the liabilities and not in the cash.
  const cards = accounts.filter(isCard);
  const openingCards = -openingOf(cards) || 0;
  const cardsMovement = -movedIn(cards, inPeriod) || 0;
  const assets = linesOf('asset').sort(largestFirst);
  const owed = linesOf('liability').sort((a, b) => (a.label === NOT_CATEGORISED) - (b.label === NOT_CATEGORISED)
    || (b.label === MORTGAGE_LOANS) - (a.label === MORTGAGE_LOANS) || largestFirst(a, b));

  const reserves = linesOf('equity').sort(largestFirst);

  const sheet = [];
  const put = (row) => sheet.push(row) - 1;
  const balanceRow = (label, opening, movement, note = '', extra = {}) =>
    put({ style: 'line', cells: [label, round2(opening), round2(movement), round2(opening + movement), note], ...extra });
  const balanceTotal = (label, parts, note = '', style = 'total', range = null) => {
    const at = (column) => sum(parts.map(([sign, row]) => sign * sheet[row].cells[column]));
    return put({ style, cells: [label, at(1), at(2), at(3), note], ...(range ? { sumRows: range } : { addRows: parts }) });
  };
  const balanceBlock = (rows, label) => {
    const range = [rows[0], rows.at(-1)];
    return balanceTotal(label, rows.map((row) => [1, row]), '', 'total', range);
  };

  put(heading('ASSETS (what the company has)'));
  const assetRows = (assets.length ? assets : [{ label: 'Property purchases', opening: 0, values: [] }])
    .map((line) => balanceRow(line.label, line.opening, sum(line.values), 'Money paid for property in the bank records. The original cost of older properties is not included.'));
  assetRows.push(balanceRow('Cash at bank and in hand', openingCash, cashMovement, 'From the bank and cash accounts.'));
  const totalAssets = balanceBlock(assetRows, 'TOTAL ASSETS');
  put(heading('LIABILITIES (what the company owes)'));
  const owedRows = (owed.length ? owed : [{ label: 'Loans', opening: 0, values: [] }]).map((line) =>
    balanceRow(line.label, line.opening, sum(line.values), line.label === NOT_CATEGORISED ? 'Choose a head for these entries.' : ''));
  if (cards.length) owedRows.push(balanceRow('Credit cards owed', openingCards, cardsMovement, 'What was spent on the cards and not paid back yet.'));
  const totalOwed = balanceBlock(owedRows, 'TOTAL LIABILITIES');
  const netAssets = balanceTotal('NET ASSETS (assets less liabilities)', [[1, totalAssets], [-1, totalOwed]], '', 'grand');
  put(heading('CAPITAL AND RESERVES'));
  const reserveRows = reserves.map((line) => balanceRow(line.label, line.opening, sum(line.values)));
  const capital = reserves.length
    ? balanceRow('Other opening capital', sheet[netAssets].cells[1] - sum(reserves.map((line) => line.opening)), 0, 'The rest of the opening net assets, with the profit made before this period.')
    : balanceRow('Opening capital and reserves', sheet[netAssets].cells[1], 0, 'Equal to the opening net assets.');
  const profit = balanceRow('Profit for the period (after tax)', 0, figure(afterTax), 'From the Profit and Loss.');
  const totalCapital = balanceBlock([...reserveRows, capital, profit], 'TOTAL CAPITAL AND RESERVES');

  const movements = [heading('ASSETS: money paid out')];
  for (const { label, values } of assets) movements.push(monthlyRow(label, values));
  movements.push(heading('LIABILITIES: money received less money paid back'));
  for (const { label, values } of owed) movements.push(monthlyRow(label, values));
  if (cards.length) movements.push(monthlyRow('Credit cards owed', months.map((own) => -movedIn(cards, (month) => month === own) || 0)));

  if (reserves.length) {
    movements.push(heading('CAPITAL AND RESERVES: money put in less money taken out'));
    for (const { label, values } of reserves) movements.push(monthlyRow(label, values));
  }

  // --- Rent receipts ---------------------------------------------------------------------------
  const propertyById = new Map(properties.map((p) => [idOf(p), p]));
  const unitsOf = new Map(properties.map((p) => [idOf(p), units.filter((u) => idOf(u.propertyId) === idOf(p) && u.isActive !== false)]));
  const places = new Map();
  const placeOf = (propertyId, unitId) => {
    const owned = unitsOf.get(propertyId) || [];
    const unit = owned.length > 1 ? units.find((u) => idOf(u) === unitId) : owned[0];
    const property = propertyById.get(propertyId);
    const key = `${propertyId}:${owned.length > 1 ? unitId : ''}`;
    if (!places.has(key)) {
      const lease = leases
        .filter((l) => idOf(l.propertyId) === propertyId && (owned.length <= 1 || idOf(l.unitId) === unitId))
        .filter((l) => !['TERMINATED', 'EXPIRED'].includes(l.status) && monthOf(l.startDate) <= lastMonth)
        .sort((a, b) => new Date(b.startDate) - new Date(a.startDate))[0];
      const missing = owned.length > 1 && !unit;
      const gross = missing ? 0 : round2(lease?.rentAmount || unit?.targetRent || property?.contractualRent || 0);
      places.set(key, {
        property: property?.name || 'Not linked to a property',
        unitCount: owned.length,
        // What the screen opens, or writes to, from this line.
        link: property && { propertyId, unitId: idOf(unit), tenantId: idOf(lease?.tenantId) },
        unit: missing ? NO_UNIT : unit?.unitName || property?.name || '-',
        gross, fee: round2(lease?.agentCommission || 0), dueDay: lease?.rentDueDay || '', leased: Boolean(lease), values: blank(),
      });
    }
    return places.get(key);
  };
  for (const property of properties.filter((p) => p.isActive !== false)) {
    const owned = unitsOf.get(idOf(property));
    if (owned.length > 1) owned.forEach((unit) => placeOf(idOf(property), idOf(unit)));
    else placeOf(idOf(property), '');
  }
  for (const { tx, at, amount } of rentRows) placeOf(idOf(tx.propertyId), idOf(tx.unitId)).values[at] += amount;
  // Left blank, not zero, where no lease says what rent was due.
  for (const [key, owed] of rentOwed) {
    const [propertyId, unitId = ''] = key.split(':');
    if (!owed.amount && !owed.monthOwed && !places.has(key) && !places.has(`${propertyId}:`)) continue;
    const place = placeOf(propertyId, unitId);
    place.owed = round2((place.owed || 0) + owed.amount);
    place.missed ||= owed.missed;
    place.monthOwed = round2((place.monthOwed || 0) + (owed.monthOwed || 0));
    place.monthMissed ||= owed.monthMissed;
  }
  const byName = (a, b) => a.property.localeCompare(b.property, 'en', { numeric: true }) || a.unit.localeCompare(b.unit, 'en', { numeric: true });
  const rents = [...places.values()].sort(byName);
  const listed = (rows, label, columnCount, keepText = []) => {
    const cells = Array.from({ length: columnCount }, (_, c) => (c === 0 ? label : keepText.includes(c) ? '' : sum(rows.map((row) => Number(row.cells[c]) || 0))));
    return { style: 'grand', cells, sumRows: rows.length ? [0, rows.length - 1] : null, skip: keepText };
  };
  const rentTable = rents.map((r) => {
    const values = r.values.map(round2);
    return { style: 'line', cells: [r.property, r.unit, r.gross, -r.fee || 0, round2(r.gross - r.fee), r.dueDay, ...values, sum(values)] };
  });

  // --- Interest payments -----------------------------------------------------------------------
  const interest = new Map();
  for (const { tx, at, amount } of interestRows) {
    const property = propertyById.get(idOf(tx.propertyId));
    const own = String(tx.subHeadId?.name || tx.subHead || '').trim();
    const name = property?.name || (own && !/interest/i.test(own) ? own : String(tx.narration || '').trim().slice(0, 60)) || 'Not linked to a property';
    if (!interest.has(name)) {
      const lenders = property ? mortgages.filter((m) => idOf(m.propertyId) === idOf(property)).map((m) => m.lenderName) : [];
      interest.set(name, { property: name, unit: '', lender: [...new Set(lenders)].join(', ') || '-', values: blank(), count: 0 });
    }
    const row = interest.get(name);
    row.values[at] += amount;
    row.count += 1;
  }
  const interestList = [...interest.values()].sort(byName);
  const interestTable = interestList.map((r) => {
    const values = r.values.map(round2);
    const paidMonths = values.filter(Boolean).length;
    return { style: 'line', cells: [r.property, r.lender, ...values, sum(values), paidMonths ? round2(sum(values) / paidMonths) : 0, r.count] };
  });

  // --- Summary ---------------------------------------------------------------------------------
  // One line for each unit, so a building with several units is not shown as one large rent.
  const nameCount = new Map();
  for (const r of rents) nameCount.set(r.unit, (nameCount.get(r.unit) || 0) + 1);
  const summaryRows = rents.map((r) => {
    const shared = r.unitCount > 1;
    const name = !shared ? r.property : r.unit === NO_UNIT || nameCount.get(r.unit) > 1 ? `${r.property}: ${r.unit.replace(/^No/, 'no')}` : r.unit;
    return { ...r, name, shared, net: r.gross - r.fee, rent: sum(r.values), interest: 0 };
  });
  // Interest is paid for the whole building, so a building with several units gets a line of its own for it.
  for (const r of interestList) {
    const paid = sum(r.values);
    const own = summaryRows.find((row) => row.property === r.property && !row.shared);
    if (own) own.interest += paid;
    else {
      const last = summaryRows.findLastIndex((row) => row.property === r.property);
      const row = { name: last < 0 ? r.property : `${r.property}: whole building`, property: r.property, gross: 0, fee: 0, net: 0, rent: 0, interest: paid, needs: ['interest', 'afterInterest'] };
      summaryRows.splice(last < 0 ? summaryRows.length : last + 1, 0, row);
    }
  }
  const withoutLease = rents.filter((r) => !r.leased && (r.gross || sum(r.values))).map((r) => r.unit);
  // One month is coloured by its own rent; a longer period by everything still owed.
  const colourOf = (r) => {
    const [owed, missed] = oneMonth ? [r.monthOwed, r.monthMissed] : [r.owed, r.missed];
    return owed > 0 ? { fill: missed ? 'red' : 'green' } : {};
  };
  const byProperty = summaryRows.map((r) => ({
    style: 'line',
    ...(r.needs ? { needs: r.needs } : {}),
    ...colourOf(r),
    ...(r.link ? { link: { ...r.link, owed: r.owed > 0 } } : {}),
    cells: [
      r.name, round2(r.gross), r.fee ? -round2(r.fee) : 0, round2(r.net), round2(r.rent), r.owed === undefined ? '' : round2(r.owed),
      round2(r.gross * 12), round2(r.net * 12), round2(r.interest), round2(r.rent - r.interest),
      ...(oneMonth ? [r.owed === undefined ? '' : r.monthOwed] : []),
    ],
    minus: [9, 4, 8],
  }));
  const rentValues = pnl.find((row) => row.cells[0] === RENT)?.cells.slice(1, -1) || blank();
  const interestValues = pnl[interestLine].cells.slice(1, -1);
  const byMonth = months.map((month, i) => ({
    style: 'line',
    cells: [shortMonth(month), rentValues[i], interestValues[i], round2(rentValues[i] - interestValues[i]), pnl[afterTax].cells[i + 1]],
    minus: [3, 1, 2],
  }));

  const lastDay = new Date(Date.UTC(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5)), 0));
  const asAt = lastDay < now ? lastDay : now;
  const isCurrent = lastDay >= now;
  const bankNow = sum(accounts.map((a) => a.currentBalance));
  // Rent is only expected where a lease is running.
  const expectedRent = sum(rents.filter((r) => r.leased).map((r) => r.gross));
  const outstandingRent = sum(rents.map((r) => r.owed));
  const checks = [
    { label: 'Balance sheet: net assets less capital and reserves', value: round2(sheet[netAssets].cells[3] - sheet[totalCapital].cells[3]), type: 'money' },
    { label: 'Rent receipts less rental income in the Profit and Loss', value: round2(sum(rentTable.map((r) => r.cells.at(-1))) - sum(rentValues)), type: 'money' },
    { label: 'Interest payments less interest in the Profit and Loss', value: round2(sum(interestList.flatMap((r) => r.values)) - sum(interestValues)), type: 'money' },
    ...(isCurrent ? [{ label: cards.length ? 'Cash less cards owed in this report, less the account balances now' : 'Cash in this report less the account balances now',
      value: round2(openingCash + cashMovement - openingCards - cardsMovement - bankNow), type: 'money' }] : []),
    { label: 'Entries with no recognised head', value: needsReview, type: 'number' },
  ];

  const money = (label, key) => ({ label, type: 'money', ...(key ? { key } : {}) });
  const text = (label) => ({ label, type: 'text' });
  const sectionNames = { income: 'Income', expense: 'Operating expenses', finance: 'Mortgage interest', tax: 'Corporation tax', asset: 'Balance sheet: assets', liability: 'Balance sheet: liabilities', equity: 'Balance sheet: capital and reserves' };
  const rentColumns = withMonths([text('Property'), text('Unit'), money('Gross rent (pm)'), money('Agent fee'), money('Net rent (pm)'), { label: 'Due day', type: 'number' }]);
  const interestColumns = withMonths([text('Property'), text('Lender')], [money('Average per month paid'), { label: 'Payments', type: 'number' }]);
  const averageColumn = interestColumns.length - 2;

  const outstandingNote = [
    `Total outstanding is the rent tenants still owe on ${asAt.toISOString().slice(0, 10).split('-').reverse().join('/')}.`,
    withoutLease.length && `Not included because no lease is entered: ${withoutLease.join(', ')}.`,
  ].filter(Boolean).join(' ');

  const bankNote = (name, list) => (list.some(({ tx }) => tx.gvKind) ? `${name} is the bank figure plus the JV entries.` : `${name} is the real bank figure.`);
  const tables = [
    {
      id: 'summary', sheet: 'Rent Summary', title: 'Rent Summary',
      note: (summaryRows.some((r) => r.shared) ? 'A building with several units has one line for each unit. ' : '') + (oneMonth
        ? 'Red: nothing was paid for this month. Green: this month was paid in part. No colour: this month is paid or not due yet, or there is no lease.'
        : 'Red: at least one month has no rent paid at all. Green: rent was paid, but less than was due. No colour: nothing is owed, or there is no lease.'),
      // Columns with a key can be left out of the screen, the PDF and the Excel file. The page starts without the extra ones.
      columns: [
        text('Property'), money('Gross rent (pm)', 'grossMonth'), money('Agent fee', 'agentFee'), money('Net rent (pm)', 'netMonth'),
        { ...money('Rent received', 'received'), note: bankNote('Rent received', rentRows) }, { ...money('Total outstanding', 'outstanding'), note: outstandingNote },
        ...[{ ...money('Gross rent (year)', 'grossYear'), note: 'Gross rent (year) is the monthly rent x 12.' }, { ...money('Net rent (year)', 'netYear'), note: 'Net rent (year) is the monthly net rent x 12.' },
          { ...money('Interest paid', 'interest'), note: bankNote('Interest paid', interestRows) }, money('Rent less interest', 'afterInterest'),
          ...(oneMonth ? [{ ...money('Unpaid this month', 'monthOwed'), note: 'Unpaid this month is what is left of this month\'s own rent.' }] : [])]
          .map((column) => ({ ...column, extra: true })),
      ],
      rows: [...byProperty, listed(byProperty, 'TOTAL', oneMonth ? 11 : 10)],
    },
    {
      id: 'summary-months', sheet: 'Monthly Summary', title: 'Summary by Month', note: '',
      columns: [text('Month'), money('Rent received'), money('Interest paid'), money('Rent less interest'), money('Profit after tax')],
      rows: [...byMonth, listed(byMonth, 'TOTAL', 5)],
    },
    { id: 'profit-and-loss', sheet: 'Profit and Loss', title: 'Profit and Loss', note: 'Bank basis: money is counted on the day it was received or paid.', columns: withMonths([text('Line')]), rows: pnl },
    {
      id: 'balance-sheet', sheet: 'Balance Sheet', title: 'Balance Sheet',
      note: 'Draft from the bank records only. Older property costs and loan balances are not included, so ask the accountant before using it for the yearly accounts.',
      columns: [text('Line'), money('Opening'), money('Movement'), { ...money('Closing'), sumOf: [1, 2] }, { ...text('Note'), wide: true }], rows: sheet,
    },
    { id: 'balance-movements', sheet: 'BS Movements', title: 'Balance Sheet Movements by Month', note: 'A minus liability means more was paid back or lent out than received.', columns: withMonths([text('Line')]), rows: movements },
    {
      id: 'rent-receipts', sheet: 'Rent Receipts', title: 'Rent Receipts', note: 'Gross rent, agent fee and due day come from the lease. Without a lease, the rent saved on the property is shown.',
      columns: rentColumns, rows: [...rentTable, listed(rentTable, 'TOTAL', rentColumns.length, [1, 5])],
    },
    {
      id: 'interest-payments', sheet: 'Interest Payments', title: 'Mortgage Interest Payments', note: '',
      columns: interestColumns, rows: [...interestTable, listed(interestTable, 'TOTAL', interestColumns.length, [1, averageColumn])],
    },
    {
      id: 'mapping', sheet: 'Where Entries Go', title: 'Where Each Head Is Counted', note: 'Money in is positive and money out is negative.',
      columns: [text('Head'), text('Sub head'), text('Report'), text('Line'), { label: 'Entries', type: 'number' }, money('Total')],
      rows: [...mapping.values()].sort((a, b) => a.names.join().localeCompare(b.names.join()))
        .map((m) => ({ style: 'line', cells: [...m.names, sectionNames[m.section], m.line, m.count, round2(m.total)] })),
    },
  ];

  return {
    companyId, companyName, months, from: firstMonth, to: lastMonth,
    periodLabel: oneMonth ? shortMonth(firstMonth) : `${shortMonth(firstMonth)} to ${shortMonth(lastMonth)}`,
    asAt: asAt.toISOString().slice(0, 10),
    totals: {
      expectedRent, outstandingRent, leasedCount: rents.filter((r) => r.leased).length,
      income: figure(totalIncome), rent: sum(rentValues), expenses: figure(totalExpenses), interest: figure(interestLine),
      profitBeforeTax: figure(beforeTax), tax: figure(taxLine), profitAfterTax: figure(afterTax), cash: round2(openingCash + cashMovement),
    },
    checks,
    tables: oneMonth ? tables.filter((table) => table.id !== 'summary-months').map(withoutTotals) : tables,
  };
};

/** Leave out the rows whose only figures are in columns that are hidden. The total covers one unbroken block of rows. */
const withoutEmptyRows = (table, keys) => {
  const isEmpty = (row) => row.needs?.every((key) => keys.includes(key));
  const dropped = table.rows.filter(isEmpty).length;
  if (!dropped) return table;
  const rows = table.rows.filter((row) => !isEmpty(row))
    .map((row) => (row.sumRows ? { ...row, sumRows: row.sumRows[1] - dropped < row.sumRows[0] ? null : [row.sumRows[0], row.sumRows[1] - dropped] } : row));
  return { ...table, rows };
};

/** The table with only the columns at the given positions. Everything that points at a column moves with it. */
const keepColumns = (table, kept) => {
  if (kept.length === table.columns.length) return table;
  const move = (positions) => positions.map((i) => kept.indexOf(i));
  return {
    ...table,
    columns: kept.map((i) => {
      const { sumOf, ...column } = table.columns[i];
      return sumOf && !move(sumOf).includes(-1) ? { ...column, sumOf: move(sumOf) } : column;
    }),
    rows: table.rows.map(({ minus, skip, ...row }) => ({
      ...row,
      // Heading rows hold their label only.
      cells: row.cells.length === table.columns.length ? kept.map((i) => row.cells[i]) : row.cells,
      // Without its two source columns, a difference is written as a plain figure.
      ...(minus && !move(minus).includes(-1) ? { minus: move(minus) } : {}),
      ...(skip ? { skip: move(skip).filter((i) => i >= 0) } : {}),
    })),
  };
};

/** For one month, a total or an average of the months would only repeat the month itself. */
const withoutTotals = (table) => keepColumns(table, table.columns.flatMap(({ label, sumOf }, i) =>
  ((label === 'Total' && sumOf) || label === 'Average per month paid' ? [] : [i])));

/** A table's note, with what its own columns add to it. */
export const noteOf = ({ note, columns }) => [note, ...columns.map((column) => column.note)].filter(Boolean).join(' ');

/** The report with one of its tables only, for a file of just that report. Without an id it is left whole. */
export const onlyTable = (report, id) => {
  if (!id) return report;
  const tables = report.tables.filter((table) => table.id === id);
  if (!tables.length) throw Object.assign(new Error('This report is not available for the chosen period.'), { statusCode: 400 });
  return { ...report, tables, single: true };
};

/** The report without the columns whose keys are given. */
export const hideColumns = (report, keys) => ({
  ...report,
  tables: report.tables.map((table) =>
    keepColumns(withoutEmptyRows(table, keys), table.columns.flatMap((column, i) => (column.key && keys.includes(column.key) ? [] : [i])))),
});

/** Each month's bill up to a day: what is left of it, and whether the tenant paid nothing. Commission kept by the agent is not a payment. */
export const billsUntil = (account, periodEnd) => {
  const rows = account.rows.filter((r) => new Date(r.date) <= periodEnd);
  const paid = allocateRent({ ...account, rows });
  const commission = new Map(rows.filter((r) => r.transactionType === 'AGENT_COMMISSION').map((r) => [r.billingMonth, r.received]));
  return rows.filter((r) => r.transactionType === 'RENT_DUE' && r.charged > 0).map(({ billingMonth: month, charged }) => {
    const covered = paid.get(month) || 0;
    const kept = commission.get(month) || 0;
    return { month, left: round2(Math.max(0, charged - covered)), missed: charged > kept && covered - kept < 0.01 };
  });
};

/** Did any month's bill get nothing from the tenant? */
export const hasMissedMonth = (account, periodEnd) => billsUntil(account, periodEnd).some((bill) => bill.missed);

/** What is unpaid of one month's own rent, as { monthOwed, monthMissed }. */
export const owedForMonth = (account, periodEnd, month) => {
  const unpaid = billsUntil(account, periodEnd).filter((bill) => bill.month === month && bill.left > 0);
  return { monthOwed: round2(unpaid.reduce((total, bill) => total + bill.left, 0)), monthMissed: unpaid.some((bill) => bill.missed) };
};

/** Rent still owed on each unit's leases at the end of a day, as Map('property id:unit id' -> { amount, missed, monthOwed, monthMissed }). */
const loadRentOwed = async (companyId, periodEnd, now, month) => {
  const { accounts } = await loadRentAccounts(companyId, now);
  const owed = new Map();
  for (const account of accounts) {
    const { lease } = account;
    if (!lease || new Date(lease.accountStartDate || lease.startDate) > periodEnd) continue;
    const id = `${idOf(account.property)}:${idOf(account.unit)}`;
    const { amount, missed, monthOwed, monthMissed } = owed.get(id) || { amount: 0, missed: false, monthOwed: 0, monthMissed: false };
    const own = owedForMonth(account, periodEnd, month);
    const balance = runRentAccounts([account], { periodEnd }).closingBalance;
    owed.set(id, {
      amount: round2(amount + balance), missed: missed || (balance > 0 && hasMissedMonth(account, periodEnd)),
      monthOwed: round2(monthOwed + own.monthOwed), monthMissed: monthMissed || own.monthMissed,
    });
  }
  return owed;
};

/** Load a company's posted records and work out its monthly reports. */
export const buildMonthlyReport = async (companyId, { from, to } = {}) => {
  const posted = { companyId, isDeleted: { $ne: true }, status: 'POSTED' };
  const first = await Transaction.findOne(posted).sort({ transactionDate: 1 }).select('transactionDate').lean();
  const months = resolveMonths({ from, to });
  const [year, month] = months.at(-1).split('-').map(Number);
  const now = new Date();
  const periodEnd = new Date(Math.min(Date.UTC(year, month, 1) - 1, now));
  const [transactions, accounts, properties, units, leases, mortgages, mortgagePayments, receiptIds, rentOwed] = await Promise.all([
    Transaction.find({ ...posted, transactionDate: { $lt: new Date(Date.UTC(year, month, 1)) } })
      .select('transactionDate transactionType accountId counterAccountId categoryId headId subHeadId head subHead amount direction gvKind propertyId unitId narration accountingClassification')
      .populate('categoryId headId subHeadId', 'name type isRentalHead')
      .sort({ transactionDate: 1 })
      .lean(),
    Account.find({ companyId }).select('openingBalance currentBalance accountType').lean(),
    Property.find({ companyId }).select('name contractualRent isActive').lean(),
    Unit.find({ companyId }).select('unitName propertyId targetRent isActive').lean(),
    TenancyAgreement.find({ companyId }).select('tenantId propertyId unitId startDate status rentAmount rentDueDay agentCommission').lean(),
    Mortgage.find({ companyId }).select('propertyId lenderName').lean(),
    MortgagePayment.find({ companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } }).select('transactionId interestAmount principalAmount feeAmount').lean(),
    rentReceiptTransactionIds(companyId),
    loadRentOwed(companyId, periodEnd, now, months.at(-1)),
  ]);
  const company = getCompanyById(companyId);
  const report = composeMonthlyReport({
    companyId, companyName: company?.legalName || company?.name || 'PIXX Property', months, transactions, accounts, properties, units, leases,
    mortgages, mortgagePayments, rentReceiptIds: new Set(receiptIds.filter(Boolean).map(String)), rentOwed, now,
  });
  return { ...report, year: reportYear({ firstMonth: first && monthOf(first.transactionDate), now }) };
};
