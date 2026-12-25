import { COMPANIES } from '../config/companies.js';
import { round2 } from './ledgerService.js';

/**
 * Finds the Head, Sub Head and property of an imported bank row. In this order:
 *  1. how the same words were filed before in this company;
 *  2. the Head and Sub Head written in the file;
 *  3. well-known words ("council tax", "funding circle").
 * Nothing here writes to the database, and no category is ever invented.
 */

const id = (value) => (value ? String(value._id || value) : null);

export const cleanText = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// ---------------------------------------------------------------------------
// Spelling
// ---------------------------------------------------------------------------

/** Edit distance where two swapped letters count as one mistake. */
const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
};

/** Same street word, allowing a typing mistake in longer words ("Clarance", "Protoria"). */
const sameWord = (a, b) => {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 5 || a[0] !== b[0]) return false;
  return editDistance(a, b) <= (shorter >= 7 ? 2 : 1);
};

// ---------------------------------------------------------------------------
// Properties and units
// ---------------------------------------------------------------------------

const GENERIC_PLACE_WORDS = new Set(
  ('road street avenue lane terrace drive close way court place gardens grove crescent square hill walk park house ' +
    'flat flats shop shops unit units ground floor first second third top lower upper front rear and the of rent rents ' +
    'property properties building apartment apartments studio room office parking storage residential commercial')
    .split(' ')
);

const placeKind = (text) => {
  if (/\b(shop|shops|retail)\b/.test(text)) return 'SHOP';
  if (/\b(flat|flats|apartment|apartments)\b/.test(text)) return 'FLAT';
  return null;
};

/** "10/12", "10A-12A", "12 B" and "13A, 15A & 15B" as door numbers: 10, 12, 10a, 12a, 12b ... */
const doorNumbers = (text) =>
  new Set(
    [...cleanText(text).matchAll(/\b(\d{1,4})(?: ?([a-h])\b)?/g)].map(([, number, letter]) => number + (letter || ''))
  );
const withoutLetter = (numbers) => new Set([...numbers].map((n) => n.replace(/[a-z]$/, '')));

const overlap = (a, b) => {
  const common = [...a].filter((x) => b.has(x)).length;
  return common / (a.size + b.size - common || 1);
};

/** Words of a place name that identify it, with neighbours joined so "Lake Walk" equals "Lakewalk". */
const streetWords = (text) => {
  const words = cleanText(text).split(' ').filter((w) => /^[a-z]+$/.test(w));
  return words
    .map((word, i) => ({ word, joined: words[i + 1] ? word + words[i + 1] : null }))
    .filter(({ word }) => word.length >= 4 && !GENERIC_PLACE_WORDS.has(word));
};

/** Where the street starts in the cleaned text, or -1 when the text does not name it. */
const findStreet = (text, street) => {
  const words = [...text.matchAll(/[a-z]+/g)].map((m) => ({ word: m[0], at: m.index }));
  const hit = words.find(
    ({ word }, i) =>
      sameWord(word, street.word) ||
      (street.joined && word === street.joined) ||
      (words[i + 1] && word + words[i + 1].word === street.word)
  );
  return hit ? hit.at : -1;
};

const preparePlace = (name) => {
  const text = cleanText(name);
  const [street] = streetWords(name);
  return { street, numbers: doorNumbers(name), kind: placeKind(text) };
};

/** How well a text names a place: 0 when the street or the door number is a different one. */
const placeScore = (text, place) => {
  if (!place.street) return 0;
  const at = findStreet(text, place.street);
  if (at < 0) return 0;
  // Only numbers written before the street are door numbers; later ones are postcodes and references.
  const numbers = doorNumbers(text.slice(0, at));
  if (!numbers.size || !place.numbers.size) return 0.3;
  const base = overlap(withoutLetter(numbers), withoutLetter(place.numbers));
  if (!base) return 0;
  const kind = placeKind(text);
  const kindScore = kind && place.kind ? (kind === place.kind ? 1 : -1) : 0;
  return 1 + 2 * base + overlap(numbers, place.numbers) + kindScore;
};

/** The single best place, or null when nothing fits or two fit equally well. */
const bestPlace = (scored) => {
  const ranked = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  if (ranked[1] && ranked[1].score === ranked[0].score) return null;
  return ranked[0];
};

export const buildPlaceFinder = (properties, units) => {
  const prepared = properties.map((property) => ({
    property,
    place: preparePlace(property.name),
    units: units
      .filter((u) => id(u.propertyId) === id(property))
      .map((unit) => {
        const own = preparePlace(unit.unitName);
        const kind = own.kind || (unit.unitType === 'RETAIL_SHOP' ? 'SHOP' : unit.unitType === 'FLAT' ? 'FLAT' : null);
        return { unit, place: { ...own, street: own.street || preparePlace(property.name).street, kind } };
      }),
  }));

  return (rawText) => {
    const text = cleanText(rawText);
    const scored = prepared.map((p) => {
      const unitScores = p.units.map((u) => ({ unit: u.unit, score: placeScore(text, u.place) }));
      return {
        ...p,
        unitScores,
        // The shop or flat in the name of a building with several units is only one of its units.
        score: Math.max(
          placeScore(text, p.units.length > 1 ? { ...p.place, kind: null } : p.place),
          ...unitScores.map((u) => u.score)
        ),
      };
    });
    const found = bestPlace(scored);
    if (!found) return null;
    const unit = found.units.length === 1 ? found.units[0].unit : bestPlace(found.unitScores)?.unit || null;
    return { property: found.property, unit, exact: found.score > 1 };
  };
};

// ---------------------------------------------------------------------------
// Heads and sub heads
// ---------------------------------------------------------------------------

const INTEREST_HEAD = 'interest expenses';

/** Words that say what a bank row is, whichever company it belongs to. First match wins. */
const KEYWORD_RULES = [
  ['OUT', /\b(property purchase|auction deposit)\b/, 'Property Purchase', null],
  ['OUT', /\b(atm|cash withdrawal|cash machine)\b/, 'Others', 'Cash Withdrawal'],
  ['ANY', /\bcapital on ta[bp]\b/, 'Loan', 'Capital on Tap'],
  ['ANY', /\bfunding circle\b/, 'Loan', 'Funding Circle'],
  ['ANY', /\bcamden cycles\b/, 'Loan', 'Camden Cycles Ltd'],
  ['ANY', /\belite corporate\b/, 'Loan', 'Elite Corporate Alliance Ltd'],
  ['ANY', /\bdirectors? loan\b/, 'Loan', 'Director Loan'],
  ['ANY', /\bintra company\b/, 'Loan', 'Intra Company Loan'],
  ['IN', /\bremortgage\b/, 'Loan', 'Remortgage'],
  ['IN', /\bcouncil\b.*\brefund\b/, 'Income', 'Council Refund'],
  ['IN', /\bpositive energy\b/, 'Income', 'Positive Energy'],
  ['IN', /\bbank\b.*\brefund\b/, 'Income', 'Bank Fee Refund'],
  ['IN', /\brent\b/, 'Income', 'Rent'],
  ['OUT', /\bcorporation tax\b/, 'Admin Expenses', 'Corporation Tax'],
  ['OUT', /\blbbd rents?\b/, 'Admin Expenses', 'LBBD Rents'],
  ['OUT', /\b(council tax|business rates|nndr|borough council|city council|barking and dagenham)\b/, 'Admin Expenses', 'Council Tax'],
  ['OUT', /\brent deposit insurance\b/, 'Admin Expenses', 'Rent Deposit Insurance'],
  ['OUT', /\bdeposit refund\b/, 'Admin Expenses', 'Rent Depsit Refund'],
  ['OUT', /\b(landlord|building|buildings|property|properties) insurance\b/, 'Admin Expenses', 'Properties Insurance'],
  ['OUT', /\binsurance\b/, 'Admin Expenses', 'Insurance'],
  ['OUT', /\b(bank|commission|account|transaction) (charges?|fees?)\b/, 'Admin Expenses', 'Bank Charges'],
  ['OUT', /\b(accountants?|accountancy|bookkeeping|bookkeeper)\b/, 'Admin Expenses', 'Accountant Fee'],
  ['OUT', /\b(legal|solicitors?|architects?|architectural|building control|conveyancing|geotechnical|surveyors?)\b/, 'Admin Expenses', 'Legal Expenses'],
  ['OUT', /\bstorage\b/, 'Admin Expenses', 'Storage Rent'],
  ['OUT', /\b(landlor?a?r?d viss?ion|nrla|subscriptions?)\b/, 'Admin Expenses', 'Subscriptions'],
  ['OUT', /\b(repairs?|maintenance|labour|plumbers?|plumbing|boiler|locksmiths?|handyman|roofing|electricians?)\b/, 'Admin Expenses', 'Repair and Maintainance'],
  ['OUT', /\b(positive energy|electricity|british gas|octopus energy|edf|thames water|water|utilities|utility)\b/, 'Admin Expenses', 'Utilities'],
  ['OUT', /\b(postage|royal mail)\b/, 'Admin Expenses', 'Postage'],
];

const buildHeadBook = (categories) => {
  const active = categories.filter((c) => c.isActive !== false);
  const heads = active.filter((c) => !c.parentCategoryId && c.isMainHead);
  const subs = active.filter((c) => c.parentCategoryId);
  const byId = new Map(active.map((c) => [id(c), c]));
  const named = (list, text) => {
    const wanted = cleanText(text);
    if (!wanted) return [];
    const exact = list.filter((c) => cleanText(c.name) === wanted);
    return exact.length ? exact : list.filter((c) => (c.aliases || []).some((a) => cleanText(a) === wanted));
  };
  const head = (text) => named(heads, text)[0] || null;
  const sub = (text, parent = null) => {
    const found = named(parent ? subs.filter((s) => id(s.parentCategoryId) === id(parent)) : subs, text);
    return found.length === 1 ? found[0] : null;
  };
  const childrenOf = (parent) => subs.filter((s) => id(s.parentCategoryId) === id(parent));
  return { byId, head, sub, childrenOf };
};

/** Interest is filed under one sub head per property, e.g. "82 Como Street". */
const interestSubHead = (book, head, texts) => {
  const places = book.childrenOf(head).map((sub) => ({ sub, place: preparePlace(sub.name) }));
  for (const text of texts.filter(Boolean)) {
    const found = bestPlace(places.map((p) => ({ ...p, score: placeScore(cleanText(text), p.place) })));
    if (found && found.score > 1) return found.sub;
  }
  return null;
};

/** What the file itself says. `exact` when it names one real sub head of this company. */
const headFromFile = (book, row) => {
  const headText = cleanText(row.head);
  const subText = cleanText(row.subHead);
  if (!headText && !subText) return null;

  const head = book.head(row.head);
  const sub = (head && book.sub(row.subHead, head)) || book.sub(row.subHead);
  if (sub) return { head: book.byId.get(id(sub.parentCategoryId)), sub, exact: true };
  if (/\binterest\b/.test(subText) || /\binterest\b/.test(headText)) {
    const interest = book.head(INTEREST_HEAD);
    if (interest) return { head: interest, sub: null, exact: false };
  }
  const only = book.head(row.subHead) || head;
  return only ? { head: only, sub: null, exact: false } : null;
};

const headFromWords = (book, text, direction, ownCompanyId) => {
  for (const [side, pattern, headName, subName] of KEYWORD_RULES) {
    if ((side !== 'ANY' && side !== direction) || !pattern.test(text)) continue;
    const head = book.head(headName);
    const sub = head && subName ? book.sub(subName, head) : null;
    if (head && (sub || !subName)) return { head, sub };
  }
  // Money to or from another company of the group.
  const groupCompany = COMPANIES.some((c) => {
    const [first, second] = cleanText(c.legalName).split(' ');
    return c.id !== ownCompanyId && new RegExp(`\\b${first.replace(/s$/, '')}s? ${second}\\b`).test(text);
  });
  if (groupCompany) {
    const head = book.head('Loan');
    const sub = head && book.sub('Intra Company Loan', head);
    if (sub) return { head, sub };
  }
  return null;
};

// ---------------------------------------------------------------------------
// Earlier entries
// ---------------------------------------------------------------------------

/** The payee without references, dates and bank codes: "METRO BANK 40059684 DDR" is "metro bank". */
const payeeOnly = (text) =>
  cleanText(text)
    .split(' ')
    .filter((w) => /^[a-z]+$/.test(w) && !/^(dd|ddr|ft|bgc|bbp|so|sto|bcc|cpt|fp|fpi|fpo|tfr|chg|clp)$/.test(w))
    .join(' ');

const historyKeys = (direction, memo, narrative, amount) => {
  const keys = [];
  if (cleanText(memo)) keys.push({ key: `${direction}|memo|${cleanText(memo)}`, same: true });
  if (cleanText(narrative) && cleanText(narrative) !== cleanText(memo)) {
    keys.push({ key: `${direction}|memo|${cleanText(narrative)}`, same: true });
  }
  for (const text of [memo, narrative]) {
    const payee = payeeOnly(text);
    if (payee.length < 4) continue;
    keys.push({ key: `${direction}|amount|${payee}|${round2(amount)}`, same: true });
    keys.push({ key: `${direction}|payee|${payee}`, same: false });
  }
  return keys;
};

const RECENT_ENTRIES = 12;

/** The value most entries share, when at least three in four agree. */
const agreed = (values) => {
  const counts = new Map();
  values.forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
  const [value, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return count / values.length >= 0.75 ? value : undefined;
};

/**
 * @param entries posted transactions, newest first, each with the bank's own wording as `bankText`
 */
export const buildHistory = (entries) => {
  const groups = new Map();
  for (const entry of entries) {
    const seen = new Set();
    for (const { key } of historyKeys(entry.direction, entry.narration, entry.bankText, entry.amount)) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      if (group.length < RECENT_ENTRIES) group.push(entry);
    }
  }

  return (row) => {
    for (const { key, same } of historyKeys(row.direction, row.description, row.originalNarrative, row.amount)) {
      const group = groups.get(key);
      if (!group) continue;
      const headId = agreed(group.map((e) => id(e.headId)));
      if (!headId) continue;
      const place = agreed(group.map((e) => `${id(e.propertyId) || ''}|${id(e.unitId) || ''}`));
      const propertyId = agreed(group.map((e) => id(e.propertyId) || ''));
      return {
        headId,
        subHeadId: agreed(group.map((e) => id(e.subHeadId))) || null,
        propertyId: propertyId || null,
        unitId: (place && place.split('|')[1]) || null,
        count: group.length,
        same,
      };
    }
    return null;
  };
};

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

/** The words the ledger uses for a row, from the head it was given. */
export const typeForHead = (head, sub, direction) => {
  const name = cleanText(head?.name);
  if (!head) return direction === 'IN' ? 'INCOME' : 'EXPENSE';
  if (direction === 'IN' && (sub ? sub.isRentalHead : head.isRentalHead && name !== 'income')) return 'RENT';
  if (direction === 'OUT' && (head.type === 'FINANCE_COST' || name === INTEREST_HEAD)) return 'MORTGAGE_PAYMENT';
  if (name === 'loan' || head.type === 'LIABILITY_LOAN') return 'LOAN';
  if (head.type === 'CAPITAL_EXPENDITURE') return 'CAPITAL_EXPENDITURE';
  if (name === 'others') return 'TRANSFER';
  return direction === 'IN' ? 'INCOME' : 'EXPENSE';
};

export const buildMatcher = ({ companyId, categories, properties, units, tenants, leases, mortgages, entries }) => {
  const book = buildHeadBook(categories);
  const findPlace = buildPlaceFinder(properties, units);
  const findEarlier = buildHistory(entries.filter((e) => e.headId && book.byId.has(id(e.headId))));
  const propertyById = new Map(properties.map((p) => [id(p), p]));
  const unitCount = (propertyId) => units.filter((u) => id(u.propertyId) === propertyId).length;
  const unitById = new Map(units.map((u) => [id(u), u]));
  const activeMortgages = mortgages.filter((m) => !m.status || m.status === 'ACTIVE');

  const tenantNames = tenants
    .map((tenant) => ({ tenant, name: cleanText(tenant.fullName).replace(/ (ltd|limited|llp|plc)$/, '') }))
    .filter(({ name }) => name.length >= 5);
  const findTenant = (text) => {
    const found = tenantNames.filter(({ name }) => ` ${text} `.includes(` ${name} `));
    return found.length === 1 ? found[0].tenant : null;
  };
  const findLender = (text) => {
    const found = activeMortgages.filter((m) => {
      const lender = cleanText(m.lenderName);
      const reference = cleanText(m.mortgageReference || m.accountNumber);
      return (reference.length >= 5 && text.includes(reference)) || (lender.length >= 4 && ` ${text} `.includes(` ${lender} `));
    });
    return { any: found.length > 0, one: found.length === 1 ? found[0] : null };
  };

  return (row) => {
    const text = cleanText([row.description, row.originalNarrative].join(' '));
    const earlier = findEarlier(row);
    const file = headFromFile(book, row);
    const words = headFromWords(book, text, row.direction, companyId);
    const tenant = row.direction === 'IN' ? findTenant(text) : null;
    const lender = row.direction === 'OUT' ? findLender(text) : { any: false, one: null };
    const place = findPlace(row.description) || findPlace(row.originalNarrative);

    let head = null;
    let sub = null;
    let sure = false;
    let reason = '';

    if (earlier) {
      head = book.byId.get(earlier.headId);
      sub = (earlier.subHeadId && book.byId.get(earlier.subHeadId)) || null;
      sure = earlier.same;
      reason = earlier.same
        ? `Same as ${earlier.count} earlier ${earlier.count === 1 ? 'entry' : 'entries'}`
        : `Same payee as ${earlier.count} earlier ${earlier.count === 1 ? 'entry' : 'entries'}, please check`;
      // The file names another real sub head: keep what the person wrote, and ask.
      if (file?.exact && id(file.head) !== id(head)) {
        ({ head, sub } = file);
        sure = false;
        reason = 'The file and the earlier entries differ, please check';
      }
    } else if (file?.exact) {
      ({ head, sub } = file);
      // "Intra Company Loan" is the general name; the lender may have a sub head of its own.
      if (cleanText(sub.name) === 'intra company loan' && words?.sub && id(words.head) === id(head)) sub = words.sub;
      sure = true;
      reason = 'Head and Sub Head from the file';
    } else if (words && (!file || id(file.head) === id(words.head) || !row.subHead)) {
      ({ head, sub } = words);
      sure = Boolean(file) && id(file.head) === id(words.head);
      reason = sure ? 'Head from the file, Sub Head from its words' : 'Found from its words, please check';
    } else if (file) {
      head = file.head;
      reason = 'Only the Head was found, please choose the Sub Head';
    } else if (lender.any && book.head(INTEREST_HEAD)) {
      head = book.head(INTEREST_HEAD);
      reason = 'Paid to a mortgage lender, please check';
    } else if ((tenant || (place?.exact && row.direction === 'IN')) && book.head('Income')) {
      head = book.head('Income');
      sub = book.sub('Rent', head);
      reason = `Received ${tenant ? 'from a tenant' : 'for this property'}, please check`;
    } else {
      reason = 'Not seen before, please choose the Head';
    }

    const type = typeForHead(head, sub, row.direction);
    let propertyId = null;
    let unitId = null;

    if (type === 'RENT' || type === 'MORTGAGE_PAYMENT') {
      if (earlier?.same && earlier.propertyId && propertyById.has(earlier.propertyId)) {
        propertyId = earlier.propertyId;
        unitId = earlier.unitId;
      } else if (place) {
        propertyId = id(place.property);
        unitId = id(place.unit);
        if (!place.exact) sure = false;
      } else if (type === 'MORTGAGE_PAYMENT' && lender.one) {
        propertyId = id(lender.one.propertyId);
      } else if (type === 'RENT' && tenant) {
        const own = leases.filter((l) => id(l.tenantId) === id(tenant) && ['ACTIVE', 'PERIODIC'].includes(l.status));
        if (own.length === 1) {
          propertyId = id(own[0].propertyId);
          unitId = id(own[0].unitId);
        }
      }
      if (!propertyId && !(earlier?.same && !earlier.propertyId)) {
        sure = false;
        reason = `${type === 'RENT' ? 'Rent' : 'Interest'}, but the property was not found`;
      } else if (type === 'RENT' && propertyId && !unitId && unitCount(propertyId) > 1 && !earlier?.same) {
        sure = false;
        reason = 'Rent, please choose which unit';
      }
    } else if (place?.exact) {
      propertyId = id(place.property);
    }
    if (type !== 'RENT') unitId = null; // Costs and interest belong to the whole property.

    if (type === 'MORTGAGE_PAYMENT' && !sub && cleanText(head?.name) === INTEREST_HEAD) {
      sub = interestSubHead(book, head, [row.description, propertyById.get(propertyId)?.name]);
      if (sub && propertyId && !earlier && file) {
        sure = true;
        reason = 'Interest, Sub Head from the property';
      }
    }

    const property = propertyById.get(propertyId) || null;
    const unit = unitById.get(unitId) || null;
    const ownMortgages = property ? activeMortgages.filter((m) => id(m.propertyId) === id(property)) : [];
    const mortgage = type !== 'MORTGAGE_PAYMENT' ? null : ownMortgages.length === 1 ? ownMortgages[0] : null;
    return { head, sub, type, property, unit, tenant: type === 'RENT' ? tenant : null, mortgage, sure, reason };
  };
};
