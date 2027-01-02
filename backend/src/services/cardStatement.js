import { cleanText } from './importMatcher.js';

/**
 * A credit card statement is the bank statement turned round: spending is usually written as a plus figure,
 * and the bill payment as a minus. In the ledger spending is always OUT and money paid back is always IN.
 */

const PAID_BACK = /\bpayment (received|made|thank)|\bthank you\b|\bdirect debit\b|\brepayment\b|\brefund(ed)?\b|\brewards?\b|\bcash ?back\b|\bcredit (note|adjustment)\b/;
const PAID_BACK_TYPE = /^(card )?(bill )?(payment|payments|payment in|credit|cr|refund|repayment|direct debit|reward|rewards|cashback)$/;
const BILL_PAYMENT = /\bpayment (received|made|thank)|\bthank you\b|\bdirect debit\b|\brepayment\b/;
const NOT_SPENT = /^(declined|cancelled|canceled|failed|rejected|expired|pending|reversed)$/;
const CHARGE = /\b(interest|late (payment )?fee|cash advance fee|annual fee|card fee|foreign (transaction|exchange) fee|fx fee)\b/;

/** The company paying the card bill, as the card's own statement words it. */
export const isBillPayment = (row) =>
  row.direction === 'IN' &&
  (BILL_PAYMENT.test(cleanText(`${row.description} ${row.originalNarrative || ''}`)) || /^(payment|payment in|repayment|direct debit)$/.test(cleanText(row.reference)));

/** Interest or a fee charged by the card company itself. */
export const isCardCharge = (row) => row.direction === 'OUT' && CHARGE.test(cleanText(`${row.description} ${row.originalNarrative || ''}`));

const COLUMNS = [
  // The day it was spent is wanted, and the posting date only when there is no other.
  ['dateCol', /^(transaction|trans|trx|purchase) date( time)?$/],
  ['dateCol', /^date( (time|of transaction|gmt|utc))?$/],
  ['dateCol', /\bdate\b/],
  ['descCol', /^(merchant|merchant name|supplier|payee)$/],
  ['descCol', /^(transaction )?(description|details|narrative|memo|particulars)$/],
  ['originalNarrativeCol', /^(transaction )?(description|details|narrative|memo|notes?|original.*)$/],
  ['headCol', /^(main )?head$/],
  ['subHeadCol', /^sub ?(head|category)$/],
  ['debitCol', /^(debit|debits|paid out|money out|spent|spend|purchases?|charges?|debit amount|amount debit)( gbp)?$/],
  ['creditCol', /^(credit|credits|paid in|money in|payments?|repayments?|credit amount|amount credit|payments? (and|or) credits?)( gbp)?$/],
  ['amountCol', /^(amount|(transaction|billing|billed|total|net|gbp) amount|value|net)( (in )?(gbp|pounds?|sterling))?$/],
  ['balanceCol', /^(running |account |statement |closing )?balance( gbp)?$/],
  ['typeCol', /^(transaction |entry )?type$|^(debit credit|credit debit|dr cr|cr dr)$/],
  ['statusCol', /^(transaction )?(status|state)$/],
  ['refCol', /^(transaction |payment )?(reference|ref|id)( (no|number))?$/],
];

/** Finds the columns of a card statement by their headings. A heading that is not known is left alone. */
export const detectCardColumns = (headers) => {
  const mapping = Object.fromEntries([...COLUMNS.map(([field]) => [field, -1]), ['amountCol', -1]]);
  const names = [...headers].map(cleanText);
  const taken = new Set();
  for (const [field, pattern] of COLUMNS) {
    if (mapping[field] >= 0) continue;
    const at = names.findIndex((name, i) => name && !taken.has(i) && pattern.test(name));
    if (at < 0) continue;
    mapping[field] = at;
    taken.add(at);
  }
  return mapping;
};

/** A line that was declined, or is still waiting, has not been charged to the card. */
export const notCharged = (status) => NOT_SPENT.test(cleanText(status));

const saysPaidBack = ({ text, type }) => PAID_BACK_TYPE.test(cleanText(type)) || PAID_BACK.test(cleanText(text));

/**
 * Which way round a one-column file writes spending: 'plus' or 'minus'.
 * The payments and refunds in it show this. Without any, spending is what most of the lines are.
 */
export const spendingSign = (lines) => {
  const moved = lines.filter((l) => l.value);
  const known = moved.filter(saysPaidBack);
  const paidBackPlus = known.filter((l) => l.value > 0).length;
  const mixed = moved.some((l) => l.value > 0) && moved.some((l) => l.value < 0);
  if (mixed && known.length && paidBackPlus * 2 !== known.length) return paidBackPlus * 2 > known.length ? 'minus' : 'plus';
  const plus = moved.filter((l) => l.value > 0).length;
  return plus * 2 >= moved.length ? 'plus' : 'minus';
};

/** The direction of each line. When every figure has the same sign, only the words can show what was paid back. */
export const cardDirections = (lines, sign) => {
  const moved = lines.filter((l) => l.value);
  const oneSign = moved.every((l) => l.value > 0) || moved.every((l) => l.value < 0);
  return lines.map((line) => {
    if (!line.value) return null;
    if (oneSign) return saysPaidBack(line) ? 'IN' : 'OUT';
    return (line.value > 0) === (sign === 'plus') ? 'OUT' : 'IN';
  });
};

const DAY = 86400000;
const daysApart = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / DAY;
const firstWord = (text) => cleanText(text).split(' ')[0];

/**
 * Pairs rows with entries of the same amount, the closest first, and uses every entry once,
 * so two equal purchases on one day are not both taken for the one that is already entered.
 */
export const pairUp = (rows, entries, { near, wide = near, samePayee = () => false }) => {
  const byAmount = new Map();
  entries.forEach((e) => {
    const key = Math.round(e.amount * 100);
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key).push(e);
  });
  const pairs = [];
  rows.forEach((row) => {
    for (const entry of byAmount.get(Math.round(row.amount * 100)) || []) {
      const days = daysApart(row.transactionDate, entry.transactionDate);
      const same = samePayee(row, entry);
      if (days <= (same ? wide : near)) pairs.push({ row, entry, days, same });
    }
  });
  pairs.sort((a, b) => b.same - a.same || a.days - b.days);
  const found = new Map();
  const used = new Set();
  for (const { row, entry } of pairs) {
    if (found.has(row) || used.has(entry)) continue;
    found.set(row, entry);
    used.add(entry);
  }
  return found;
};

/** Card rows that are already in the ledger. The card company may date a line some days after it was spent. */
export const findEnteredOnCard = (rows, entries) => {
  const found = new Map();
  for (const direction of ['IN', 'OUT']) {
    const pairs = pairUp(
      rows.filter((r) => r.direction === direction),
      entries.filter((e) => e.direction === direction),
      {
        near: 1,
        wide: 5,
        samePayee: (row, entry) => {
          if (isBillPayment(row)) return isBillPayment({ direction, description: entry.narration });
          const word = firstWord(row.description);
          return word.length >= 2 && word === firstWord(entry.narration);
        },
      }
    );
    pairs.forEach((entry, row) => found.set(row, entry));
  }
  return found;
};
