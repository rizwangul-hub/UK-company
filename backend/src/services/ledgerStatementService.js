import { friendlyText } from './reportPresentation.js';
import { pounds, renderStatementPdf } from './statementPdf.js';

const DAY = 86400000;
const ukDate = (date) => new Date(date).toISOString().slice(0, 10).split('-').reverse().join('/');
const named = (value) => (value && value !== '-' ? String(value).trim() : '');
const same = (a, b) => named(a).toLowerCase() === named(b).toLowerCase();
const sum = (a, b) => Math.round((a + b) * 100) / 100;

/** Who or what the ledger is about, for the lines under the title. */
const subjectLines = ({ scope, entityDetails, reportTitle }) => {
  const e = entityDetails;
  if (e && ['PROPERTY', 'UNIT'].includes(scope)) {
    const place = e.unitName ? e.propertyId || {} : e;
    const address = [place.addressLine1, place.city, place.postcode].map(named).filter(Boolean).join(', ');
    return [['Property', e.unitName || e.name], ['Address', address]];
  }
  if (e && ['BANK', 'CASH'].includes(scope)) {
    return [['Account', e.name], ['Bank', e.bankName], ['Sort Code', e.sortCode], ['Account Number', e.accountNumber]];
  }
  if (e && scope === 'MORTGAGE') {
    return [['Lender', e.lenderName], ['Mortgage Reference', e.accountReference], ['Property', e.propertyId?.name], ['Interest Rate', e.interestRate ? `${e.interestRate}%` : '']];
  }
  return [['Ledger', String(reportTitle || 'Transaction Ledger').replace(/^(Head Ledger|Sub Head Ledger|Account Head): |: Rent Accounts$/, '')]];
};

const TITLES = { PROPERTY: 'Property Statement', UNIT: 'Property Statement', BANK: 'Bank Statement', CASH: 'Cash Statement', MORTGAGE: 'Mortgage Statement' };

/** Every ledger except the rent statements, in the same page design as the Statement of Account. */
export const renderLedgerStatementPdf = (report, logoPath) => {
  const { scope, summary = {}, entries = [], entityDetails } = report;
  const total = (key) => summary[key] || 0;
  const isAccount = Boolean(report.isLiquidity) && scope !== 'TENANT';
  const isMortgage = scope === 'MORTGAGE';
  const isDebt = Boolean(report.isMortgageDebt);
  const isProperty = ['PROPERTY', 'UNIT'].includes(scope);
  const isRent = scope === 'TENANT'; // all tenants together: the balance is what they owe

  const today = report.generatedAt || new Date();
  const first = report.periodStart || entries[0]?.date;
  const last = report.periodEnd && new Date(report.periodEnd) < new Date(today) ? report.periodEnd : today;
  const period = first ? `From ${ukDate(first)} to ${ukDate(last)}` : report.periodLabel || 'All Recorded History';
  const filtered = /filtered rows/.test(report.periodLabel || '');

  const own = [entityDetails?.unitName, entityDetails?.name, entityDetails?.propertyId?.name];
  const manyAccounts = new Set(entries.map((tx) => named(tx.accountName)).filter(Boolean)).size > 1;
  const describe = (tx) => {
    let text = friendlyText(tx.narration);
    if (isMortgage) text = text.replace(/ - Total £.*$/, '');
    const places = [...new Set([tx.propertyName, tx.unitName].map(named).filter(Boolean))];
    // Imported rent has only the property's name as its text, so say what the money was.
    if (!named(text) || places.some((place) => same(place, text)) || (isProperty && own.some((name) => same(name, text)))) {
      const kind = named(tx.subHead) || named(tx.categoryName) || 'Payment';
      const label = /^rent$/i.test(kind) ? (tx.moneyOut ? 'Rent paid back' : 'Rent received') : kind;
      if (!isProperty) return { text: label, sub: places.at(-1) || text };
      text = label;
    }
    if (text.length > 300) text = `${text.slice(0, 297)}...`;
    const sub = [
      ...places.filter((place) => !(isProperty && own.some((name) => same(name, place))) && !text.toLowerCase().includes(place.toLowerCase())),
      !isAccount && manyAccounts && named(tx.accountName),
    ].filter(Boolean).join(' / ');
    return { text, sub };
  };

  const hasPayee = !isMortgage && (isProperty || isRent || scope === 'RENT' || entries.some((tx) => named(tx.tenantName)));
  const money = (value) => (value ? pounds(value) : '');
  const amount = (label, get, width = 52) => ({ label, width, align: 'right', fit: true, get });
  const columns = [
    { label: 'Date', width: 50, fit: true, get: (tx) => ukDate(tx.date) },
    { label: 'Reference', width: hasPayee ? 84 : 92, fit: true, get: (tx) => named(tx.voucherNo) },
    { label: 'Description', width: isMortgage ? 137 : isRent ? 150 : hasPayee ? 100 : 135, get: describe },
    // The tenant who paid. It stays empty for costs, and for rent whose lease is not saved.
    ...(hasPayee ? [{ label: 'Payee', width: isRent ? 95 : 78, get: (tx) => named(tx.tenantName) }] : []),
    ...(isMortgage
      ? [
          amount('Interest', (tx) => money(tx.interestComponent)),
          amount('Capital', (tx) => money(tx.principalComponent)),
          amount('Fees', (tx) => money(tx.feeComponent), 44),
          amount('Total Paid', (tx) => money(tx.moneyOut)),
          ...(isDebt ? [amount('Debt Left', (tx) => pounds(tx.runningBalance), 60)] : []),
        ]
      : [
          ...(isRent ? [] : [{ label: 'Category', width: hasPayee ? 66 : 78, get: (tx) => named(tx.categoryName) }]),
          amount(isAccount ? 'Money Out' : 'Debit', (tx) => money(tx.moneyOut), hasPayee ? 48 : 52),
          amount(isAccount ? 'Money In' : 'Credit', (tx) => money(tx.moneyIn), hasPayee ? 48 : 52),
          amount(isAccount || isRent ? 'Balance' : 'Running Total', (tx) => pounds(isRent ? -tx.runningBalance : tx.runningBalance), hasPayee ? 60 : 64),
        ]),
  ];

  const rows = entries.map((tx) => ({ cells: columns.map((column) => column.get(tx)) }));
  const opening = isRent ? -total('openingBalance') : total('openingBalance');
  // All tenants together has one line per tenant, each with its own balance, so nothing runs on from a start.
  if (first && (isAccount || isDebt)) {
    const start = new Date(new Date(first).getTime() - DAY);
    rows.unshift({ bold: true, cells: columns.map((_, i) => [ukDate(start), '', 'Starting Balance'][i] ?? (i === columns.length - 1 ? pounds(opening) : '')) });
  }

  let before;
  let after;
  if (isMortgage) {
    before = [
      ...(isDebt && first ? [[`Debt at ${ukDate(first)}:`, opening]] : []),
      ['Interest Paid:', total('totalMortgageInterest')],
      ['Capital Repaid:', total('totalMortgagePrincipal')],
      ...(total('totalMortgageFees') ? [['Fees Paid:', total('totalMortgageFees')]] : []),
    ];
    after = [
      ['Total Paid in Period:', total('totalMoneyOut')],
      ...(isDebt ? [[`Debt Left at ${ukDate(last)}:`, total('closingBalance')]] : []),
    ];
  } else if (isRent) {
    before = [
      ...(first ? [[`Balance Forward at ${ukDate(first)}:`, opening]] : []),
      ['Total Rent Due for Period:', total('totalMoneyOut')],
    ];
    after = [
      ['Total Payments and Credits in Period:', total('totalMoneyIn')],
      [`${total('closingBalance') < 0 ? 'Tenants in Credit' : 'Total Outstanding'} at ${ukDate(last)}:`, Math.abs(total('closingBalance'))],
    ];
  } else {
    before = [
      ...(isAccount && first ? [[`Balance Forward at ${ukDate(first)}:`, opening]] : []),
      [isAccount ? 'Total Money In for Period:' : 'Total Received (Credit):', total('totalMoneyIn')],
      [isAccount ? 'Total Money Out for Period:' : 'Total Paid (Debit):', total('totalMoneyOut')],
    ];
    after = [
      ['Number of Transactions:', String(entries.length)],
      isAccount
        ? [`Closing Balance at ${ukDate(last)}:`, total('closingBalance')]
        : ['Received Less Paid:', sum(total('totalMoneyIn'), -total('totalMoneyOut'))],
    ];
  }

  return renderStatementPdf({
    title: TITLES[scope] || 'Ledger Statement',
    details: [
      ...subjectLines(report),
      ['Landlord', report.companyLegalName || report.companyName],
      ['Date', ukDate(today)],
    ].filter(([, value]) => named(value)),
    period,
    before,
    columns,
    rows,
    after,
    empty: 'No transactions match the selected period and filters.',
    notes: [
      filtered && 'Only the chosen rows are listed, so the totals are for these rows. The balances are the real account balances.',
      isProperty && `Credit is money received and Debit is money paid. ${entries.some((tx) => tx.accountName === 'GV') ? 'GV lines move an amount between two heads; no bank money moved.' : 'This shows real bank money only.'} For rent that is due, use the Statement of Account.`,
      !isProperty && !isAccount && !isMortgage && !isRent && 'Credit is money received and Debit is money paid.',
      isRent ? 'Each line is one tenant with their own balance. Amounts in brackets are owed by the tenants.' : !isMortgage && 'Amounts in brackets are below zero.',
    ].filter(Boolean),
    logoPath,
  });
};
