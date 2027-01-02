import Category from '../models/Category.js';
import Transaction from '../models/Transaction.js';
import { COMPANIES, getCompanyById } from '../config/companies.js';
import { columnsFor, makeLedger } from './allLedgerService.js';
import { readPeriod } from './expenseLedgerService.js';
import { accountLabel } from './gvService.js';
import { round2 } from './ledgerService.js';
import { friendlyText } from './reportPresentation.js';

/**
 * The company's loans: the opening balance, money received, money paid and closing balance with every other
 * company and the director, and the full ledger of each. An entry belongs to it by its head (Loan) and the
 * company is the sub head's own name ("Camden Cycles Ltd") or, under the shared "Intra Company Loan", the details.
 * A plus balance is money this company owes, and a minus is money it is owed.
 */

const idOf = (ref) => (ref ? String(ref._id ?? ref) : '');
const sum = (values) => round2(values.reduce((total, value) => total + (value || 0), 0));
const byName = (a, b) => a.name.localeCompare(b.name, 'en-GB', { numeric: true, sensitivity: 'base' });
const pounds = (value) => `£${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The ways each of our own companies is written in the bank records ("Homeward Properties Ltd").
const OWN_NAMES = [
  ['old-street', /\bold\s*street\s+(holdings?|property|properties|ltd|limited)\b|^old\s*street$/i],
  ['best-standard', /\bbest\s+stand[ae]r[dt]\b/i],
  ['sk-hamilton', /\bs\.?\s?k\.?\s+hamilton\b/i],
  ['homewards', /\bhome\s?wards?\b/i],
  ['mile-end-road', /\bmile\s+end(\s+road)?\s+(ltd|limited)\b|^mile\s+end(\s+road)?$/i],
  ['global-standard', /\bglob(al|le|el)\s+stand[ae]r[dt]\b/i],
];
const SHARED_HEAD = /^(loans?|int(ra|er)[\s-]*company loans?|)$/i;
const DIRECTOR = /\bdirector'?s?'?\s+loan\b/i;
// Sub heads of Loan that are a bank lender, the company's own savings, or only kept there by the accountant.
const NOT_A_LOAN = /\b(funding circle|capital on ta[bp]|(re)?mortgages?|savings?|reserves?|accruals?|hmrc|creditors?|deposits?|share capital)\b/i;
const BROUGHT_FORWARD = /\bb\/f\b|\bbrought forward\b|\bopening balance\b/i;
const LIMITED = /((?:[\w&'.-]+ ){1,5}(?:ltd|limited|plc|llp))\b\.?/i;
// Words that come before the name: "Loan to", "Opening balance b/f 31/01/2026 -".
const LEAD_IN = /^(?:(?:loans?|payments?|paid|transfers?|transferred|received|receipt|repayments?|repaid|returned?|refund|bank|opening|balance|bal|b\/f|brought|forward|owed|to|from|by|of|at|for)\b|(?:\d+\/\d+\/\d+|£[\d,.]+|-+)(?=\s|$)|[:|\s]+)\s*/i;

const clean = (value) => {
  let text = String(value || '').replace(/\s+/g, ' ').trim();
  while (LEAD_IN.test(text)) text = text.replace(LEAD_IN, '');
  return text;
};
const keyOf = (name) => name.toLowerCase().replace(/\b(ltd|limited)\b\.?/g, 'ltd').replace(/[^a-z0-9]+/g, ' ').trim();

/** Who a loan entry is with: { key, name, kind }, or null when it does not belong in this report (a bank lender). kind: own, director, other or person. */
export const partyOf = ({ subHead = '', narration = '' }, companyId) => {
  const find = (text) => {
    if (/\bsavings?\b/i.test(text)) return null; // the company's own savings account
    const own = OWN_NAMES.find(([id, pattern]) => id !== companyId && pattern.test(text));
    if (own) return { key: own[0], name: getCompanyById(own[0]).legalName, kind: 'own' };
    const name = clean((LIMITED.exec(clean(text))?.[1] || '').replace(/^.*\b(?:to|from)\s+/i, ''));
    return name && !OWN_NAMES.some(([, pattern]) => pattern.test(name)) ? { key: keyOf(name), name, kind: 'other' } : null;
  };
  const sub = String(subHead || '').trim();
  // One account for the director, whoever the money was paid to: its opening balance carries no name.
  if (DIRECTOR.test(sub) || (SHARED_HEAD.test(sub) && DIRECTOR.test(narration))) return { key: 'director', name: 'Director Loan', kind: 'director' };
  if (!SHARED_HEAD.test(sub)) return find(sub) || (NOT_A_LOAN.test(sub) ? null : { key: `name:${keyOf(sub)}`, name: sub, kind: 'person' });
  const company = find(narration);
  if (company || !/company/i.test(sub)) return company;
  const name = clean(narration).slice(0, 60);
  return { key: `name:${keyOf(name)}`, name: name || 'No name written', kind: 'person' };
};

// Our own companies and the director come first in the list.
const rank = ({ kind }) => ({ own: 0, director: 1 }[kind] ?? 2);

const { date, voucher, details, head, account, money } = columnsFor;
const columns = [date, voucher, { ...details, width: 220 }, head, account, money('Received', 'plus'), money('Paid', 'minus'), money('Balance', 'balance', 78)];

/** One company's loans, put together from plain records. entries: its posted loan entries up to the last day, oldest first. */
export const composeCompanyBook = ({ companyId, from, entries }) => {
  const companyName = getCompanyById(companyId).legalName;
  const parties = new Map();
  for (const tx of entries) {
    const party = partyOf(tx, companyId);
    if (!party) continue;
    if (!parties.has(party.key)) parties.set(party.key, { ...party, list: [] });
    parties.get(party.key).list.push(tx);
  }
  const ledgers = [...parties.values()].map(({ key, name, kind, list }) => {
    const signed = (tx) => (tx.direction === 'IN' ? tx.amount : -tx.amount);
    const earlier = (tx) => new Date(tx.transactionDate) < new Date(`${from}T00:00:00.000Z`);
    // A balance brought forward is where the account starts, not a loan received on that day.
    const forward = list.filter((tx) => !earlier(tx) && tx.broughtForward);
    const rows = list.filter((tx) => !earlier(tx) && !tx.broughtForward);
    const ledger = makeLedger(columns, {
      id: `${companyId}:${key}`, name, figure: 'Closing balance', showStart: true,
      start: sum(list.filter((tx) => earlier(tx) || tx.broughtForward).map(signed)),
      note: forward.map((tx) => `The opening balance includes ${pounds(tx.amount)} ${tx.direction === 'IN' ? 'owed to' : 'owed by'} ${kind === 'director' ? 'the director' : name}, brought forward on ${new Date(tx.transactionDate).toISOString().slice(0, 10).split('-').reverse().join('/')} (${tx.voucherNo || 'no voucher'}).`).join(' '),
      rows: rows.map((tx) => ({
        entryId: idOf(tx),
        cells: [tx.transactionDate, tx.voucherNo || '', friendlyText(tx.narration) || tx.reference || '', tx.subHead || 'Loan', tx.accountName || '', tx.direction === 'IN' ? tx.amount : 0, tx.direction === 'IN' ? 0 : tx.amount],
      })),
    });
    const position = !ledger.end ? 'Nothing owed' : ledger.end > 0 ? `We owe them ${pounds(ledger.end)}` : `They owe us ${pounds(ledger.end)}`;
    return { ...ledger, key, kind, position, check: '' };
  }).filter((ledger) => ledger.count || ledger.start) // nothing owed and nothing moved: not listed
    .sort((a, b) => rank(a) - rank(b) || byName(a, b));
  return { companyId, companyName, ledgers };
};

/** What the other company's own records say about the same loan. */
const checkOf = (ledger, book, books) => {
  const theirs = books.get(ledger.key);
  if (ledger.kind !== 'own' || !theirs) return '';
  const same = theirs.ledgers.find((one) => one.key === book.companyId);
  const has = (one) => Boolean(one && (one.count || one.start));
  if (!has(same)) return has(ledger) ? 'Not entered yet' : '';
  const gap = round2(ledger.end + same.end);
  return gap ? `Differ by ${pounds(gap)}` : 'Agree';
};

export const composeCompanyLoans = ({ companyId, from, to, all = false, visible, entriesOf }) => {
  const books = new Map(visible.map((id) => [id, composeCompanyBook({ companyId: id, from, entries: entriesOf(id) })]));
  const shown = (all ? visible : [companyId]).map((id) => books.get(id));
  const groups = shown.map((book) => {
    const ledgers = book.ledgers.map((ledger) => ({ ...ledger, check: checkOf(ledger, book, books) }));
    return {
      key: book.companyId, companyId: book.companyId, name: all ? book.companyName : 'All loans', columns, ledgers,
      total: { label: 'Total', amount: sum(ledgers.map((l) => l.end)), start: sum(ledgers.map((l) => l.start)), received: sum(ledgers.map((l) => l.totals[5])), paid: sum(ledgers.map((l) => l.totals[6])) },
    };
  }).filter((group) => group.ledgers.length);
  const empty = all ? shown.filter((book) => !book.ledgers.length).map((book) => book.companyName) : [];
  return {
    companyId, from, to, all, title: 'Intra Company Loans', groups,
    companyName: all ? `${shown.length} companies` : books.get(companyId).companyName,
    note: [
      `A plus balance is money ${all ? 'the company' : books.get(companyId).companyName} owes. A minus balance, or one in brackets, is money it is owed.`,
      'Mortgages and bank lenders are not included.',
      empty.length ? `No loan is entered in this period for: ${empty.join(', ')}.` : '',
    ].filter(Boolean).join(' '),
    count: groups.reduce((total, group) => total + group.ledgers.length, 0),
    entryCount: groups.reduce((total, group) => total + group.ledgers.reduce((n, ledger) => n + ledger.count, 0), 0),
  };
};

/** from and to are days, both included. all: every company the user may see; allowed: their ids, or null for all six. */
export async function buildCompanyLoans(companyId, query = {}, { allowed = null } = {}) {
  const { from, to } = readPeriod(query);
  const visible = COMPANIES.map((one) => one.id).filter((id) => id === companyId || !allowed || allowed.includes(id));
  const ofCompanies = { companyId: { $in: visible } };
  const heads = await Category.find({ ...ofCompanies, name: /^\s*(loans?|int(ra|er)[\s-]*company loans?)\s*$/i }).select('_id').lean();
  const ids = heads.map((one) => one._id);
  const subs = (await Category.find({ ...ofCompanies, parentCategoryId: { $in: ids } }).select('_id').lean()).map((one) => one._id);
  const inLoans = { $in: [...ids, ...subs] };
  const records = await Transaction.find({
    ...ofCompanies, status: 'POSTED', isDeleted: { $ne: true }, counterAccountId: null,
    transactionDate: { $lte: new Date(`${to}T23:59:59.999Z`) },
    $or: [{ headId: inLoans }, { subHeadId: inLoans }, { categoryId: inLoans }, { head: /^\s*loans?\s*$/i }, { subHead: /^\s*int(ra|er)[\s-]*company loans?\s*$/i }],
  })
    .select('companyId transactionDate voucherNo voucherId direction amount head subHead headId subHeadId categoryId accountId gvKind narration reference')
    .populate('headId subHeadId categoryId accountId', 'name').sort({ transactionDate: 1, createdAt: 1 }).lean();

  // A JV may say "b/f" on its other side only ("Property Cost b/f").
  const vouchers = [...new Set(records.filter((tx) => tx.gvKind && tx.voucherNo).map((tx) => tx.voucherNo))];
  const sides = vouchers.length ? await Transaction.find({ ...ofCompanies, voucherNo: { $in: vouchers }, isDeleted: { $ne: true } })
    .select('companyId voucherNo head subHead narration subHeadId categoryId').populate('subHeadId categoryId', 'name').lean() : [];
  const voucherOf = (tx) => `${tx.companyId}|${tx.voucherNo}`;
  const forward = new Set(sides.filter((tx) => BROUGHT_FORWARD.test([tx.head, tx.subHead, tx.subHeadId?.name, tx.categoryId?.name, tx.narration].join(' | '))).map(voucherOf));

  const entries = records.map((tx) => ({
    ...tx,
    subHead: tx.subHeadId?.name || tx.subHead || (tx.categoryId?.name ?? ''),
    accountName: tx.gvKind ? accountLabel(tx) : tx.accountId?.name || '',
    broughtForward: Boolean(tx.gvKind) && forward.has(voucherOf(tx)),
  }));
  return composeCompanyLoans({ companyId, from, to, visible, all: query.all === '1' || query.all === true, entriesOf: (id) => entries.filter((tx) => tx.companyId === id) });
}
