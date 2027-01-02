import ExcelJS from 'exceljs';
import { getCompanyById } from '../config/companies.js';
import { round2 } from './ledgerService.js';
import { calculateProfitAndLoss } from './profitLossService.js';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from './reportExportService.js';
import { configureReportSheet, friendlyText, gbpNumberFormat, renderReportPdf, styleReportBand, styleReportRows, writeReportWorkbook } from './reportPresentation.js';

const GROUPS = [
  { key: 'operatingExpenses', name: 'Running costs', prefix: '' },
  { key: 'financeCosts', name: 'Mortgage and loan interest', prefix: 'Interest: ' },
  { key: 'corporationTax', name: 'Corporation Tax', prefix: '' },
];

const readDay = (value) => {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '') || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw Object.assign(new Error('Choose a valid From date and To date.'), { statusCode: 400 });
  }
  return value;
};

/** The From and To days of a request, refused when they are missing, wrong or the wrong way round. */
export const readPeriod = (query) => {
  const from = readDay(query.from);
  const to = readDay(query.to);
  if (from > to) throw Object.assign(new Error('The To date must not be before the From date.'), { statusCode: 400 });
  return { from, to };
};

/** One ledger for each expense in the profit and loss, so the total here is the same as the total there. */
export const composeExpenseLedgers = (pnl, { companyId, from, to }) => {
  const ledgers = GROUPS.flatMap(({ key, name, prefix }) => (pnl.breakdown[key] || []).map((item) => {
    let running = 0;
    return {
      id: `${key}:${item.category}`,
      name: prefix + item.category,
      group: name,
      total: item.total,
      count: item.count,
      rows: item.transactions.map((tx) => {
        running = round2(running + tx.pnlAmount);
        return {
          id: String(tx._id), date: tx.date, voucherNo: tx.voucherNo || '-', detail: friendlyText(tx.narration || tx.reference || '-'),
          property: tx.propertyName, account: tx.accountName, amount: tx.pnlAmount, running,
        };
      }),
    };
  }));
  return {
    companyId, companyName: getCompanyById(companyId)?.legalName || companyId, from, to, ledgers,
    groups: GROUPS.map(({ key, name }) => ({ name, total: pnl.summary[key] }))
      .filter((group) => ledgers.some((ledger) => ledger.group === group.name)),
    total: pnl.summary.totalExpenses,
    count: ledgers.reduce((sum, ledger) => sum + ledger.count, 0),
    toReview: { count: pnl.summary.unclassifiedCount, total: pnl.summary.unclassifiedTotal },
  };
};

export async function buildExpenseLedgers(companyId, query = {}) {
  const { from, to } = readPeriod(query);
  const pnl = await calculateProfitAndLoss({ companyId, datePreset: 'CUSTOM', startDate: from, endDate: to, includeComparison: false });
  return composeExpenseLedgers(pnl, { companyId, from, to });
}

const periodOf = (report) => `${formatUKDate(report.from)} to ${formatUKDate(report.to)}`;
const noteOf = ({ toReview }) => [
  'Money paid out in this period, as in the profit and loss. Loan repayments and property purchases are not expenses, so they are not included.',
  toReview.count > 0 && `${toReview.count} entries (${formatGBP(toReview.total)}) have no category yet and are not included.`,
].filter(Boolean).join(' ');

/** Excel tab names: 31 characters at most, some signs not allowed, and no two the same. */
export const tabNames = (names, taken = ['Summary', 'History']) => {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  return names.map((name) => {
    const base = name.replace(/: /g, ' - ').replace(/[\\/:]/g, '-').replace(/[*?[\]']/g, '').replace(/[\s,.-]+$/, '').trim() || 'Expense';
    let tab = base.slice(0, 31).trim();
    for (let n = 2; used.has(tab.toLowerCase()); n++) tab = `${base.slice(0, 30 - String(n).length).trim()} ${n}`;
    used.add(tab.toLowerCase());
    return tab;
  });
};

// A formula, because Excel opens it as a place in the same file. A stored link is saved like a web address.
export const linkTo = (text, tab, cell = 'A1') => ({ formula: `HYPERLINK("#'${tab.replace(/"/g, '""')}'!${cell}","${text.replace(/"/g, '""')}")`, result: text });
export const linkFont = { name: 'Calibri', size: 11, underline: true, color: { argb: 'FF0563C1' } };

export async function expenseLedgersExcel(report) {
  const wb = new ExcelJS.Workbook();
  const tabs = tabNames(report.ledgers.map((ledger) => ledger.name));
  const start = (name, title, widths, note) => {
    const sheet = wb.addWorksheet(name);
    sheet.columns = widths.map((width) => ({ width }));
    [title.toUpperCase(), `${report.companyName} | ${periodOf(report)} | GBP`, note].forEach((value, i) => {
      sheet.getCell(i + 1, 1).value = value;
      sheet.mergeCells(i + 1, 1, i + 1, widths.length);
    });
    styleReportBand(sheet, 1, 'title', widths.length);
    return sheet;
  };

  const summary = start('Summary', 'Expense ledgers', [46, 32, 12, 20], noteOf(report));
  summary.getCell('A3').font = { name: 'Calibri', italic: true, size: 10 };
  summary.getCell('A3').alignment = { wrapText: true, vertical: 'middle' };
  summary.getRow(3).height = 32;
  summary.getRow(5).values = ['Expense (click to open its ledger)', 'Group', 'Entries', 'Total'];
  styleReportBand(summary, 5, 'header', 4);
  let at = 6;
  const groupRows = [];
  for (const group of report.groups) {
    const first = at;
    report.ledgers.forEach((ledger, i) => {
      if (ledger.group !== group.name) return;
      summary.getRow(at).values = [linkTo(ledger.name, tabs[i]), ledger.group, ledger.count, { formula: `'${tabs[i]}'!F${6 + ledger.rows.length}`, result: ledger.total }];
      at += 1;
    });
    styleReportRows(summary, first, at - 1, { currencyColumns: [4] });
    for (let row = first; row < at; row++) summary.getCell(row, 1).font = linkFont;
    summary.getRow(at).values = [`Total ${group.name.toLowerCase()}`, null, { formula: `SUM(C${first}:C${at - 1})` }, { formula: `SUM(D${first}:D${at - 1})`, result: group.total }];
    groupRows.push(at);
    at += 1;
  }
  if (groupRows.length) {
    summary.getRow(at).values = ['TOTAL EXPENSES', null, { formula: groupRows.map((row) => `C${row}`).join('+'), result: report.count }, { formula: groupRows.map((row) => `D${row}`).join('+'), result: report.total }];
    for (const row of [...groupRows, at]) {
      styleReportRows(summary, row, row, { currencyColumns: [4] });
      styleReportBand(summary, row, 'total', 4);
    }
  } else summary.getCell('A6').value = 'No expenses in this period.';
  configureReportSheet(summary, { freezeRows: 5, headerRow: 5 });

  report.ledgers.forEach((ledger, i) => {
    const sheet = start(tabs[i], ledger.name, [13, 22, 52, 34, 24, 15, 15, 17], linkTo('Back to Summary', 'Summary'));
    sheet.getCell('A3').font = linkFont;
    sheet.getRow(5).values = ['Date', 'Voucher', 'Details', 'Property', 'Account', 'Debit', 'Credit', 'Balance'];
    styleReportBand(sheet, 5, 'header', 8);
    const last = 5 + ledger.rows.length;
    ledger.rows.forEach((row, r) => {
      const line = 6 + r;
      sheet.getRow(line).values = [new Date(row.date), sanitizeCell(row.voucherNo), sanitizeCell(row.detail), sanitizeCell(row.property), sanitizeCell(row.account),
        row.amount, 0, { formula: r ? `H${line - 1}+F${line}-G${line}` : `F${line}-G${line}`, result: row.running }];
      sheet.getCell(line, 1).numFmt = 'dd/mm/yyyy';
      sheet.getCell(line, 1).alignment = { horizontal: 'left', indent: 1 };
    });
    styleReportRows(sheet, 6, last, { currencyColumns: [6, 7, 8] });
    sheet.getRow(last + 1).values = ['TOTAL', null, null, null, null, { formula: `SUM(F6:F${last})`, result: ledger.total }, { formula: `SUM(G6:G${last})`, result: 0 }];
    styleReportBand(sheet, last + 1, 'total', 8);
    sheet.getCell(last + 1, 6).numFmt = gbpNumberFormat;
    sheet.getCell(last + 1, 6).alignment = { horizontal: 'right', vertical: 'middle', indent: 1 };
    sheet.getCell(last + 1, 7).numFmt = gbpNumberFormat;
    sheet.getCell(last + 1, 7).alignment = { horizontal: 'right', vertical: 'middle', indent: 1 };
    configureReportSheet(sheet, { freezeRows: 5, headerRow: 5, lastDataRow: last });
  });
  return Buffer.from(await writeReportWorkbook(wb));
}

export function expenseLedgersPdf(report) {
  const section = (title, tables, extra = {}) => ({
    title, company: report.companyName, logo: getCompanyLogoPath(report.companyId),
    details: [periodOf(report), `Generated: ${formatUKDate(new Date())} | GBP`], tables, ...extra,
  });
  const text = (label, width) => ({ label, width, align: 'left' });
  const number = (label, width) => ({ label, width, align: 'right' });
  return renderReportPdf({
    title: 'Expense Ledgers',
    sections: [
      section('Expense Ledgers', [{
        heading: 'All expenses', note: `${noteOf(report)} Each expense has its own ledger on the pages that follow.`, dense: true, empty: 'No expenses in this period.',
        columns: [text('Expense', 260), text('Group', 180), number('Entries', 60), number('Total', 100)],
        rows: report.groups.flatMap((group) => [
          ...report.ledgers.filter((ledger) => ledger.group === group.name).map((ledger) => [ledger.name, ledger.group, ledger.count, formatGBP(ledger.total)]),
          { style: 'total', cells: [`Total ${group.name.toLowerCase()}`, '', '', formatGBP(group.total)] },
        ]),
        total: ['TOTAL EXPENSES', '', report.count, formatGBP(report.total)],
      }]),
      ...report.ledgers.map((ledger) => section(ledger.name, [{
        heading: ledger.name, dense: true,
        columns: [text('Date', 56), text('Voucher', 95), text('Details', 215), text('Property', 135), text('Account', 95), number('Debit', 65), number('Credit', 55), number('Balance', 78)],
        rows: ledger.rows.map((row) => [formatUKDate(row.date), row.voucherNo, row.detail, row.property, row.account, formatGBP(row.amount), '', formatGBP(row.running)]),
        total: ['TOTAL', '', '', '', '', formatGBP(ledger.total), '', ''],
      }], { subtitle: `${ledger.group} | ${ledger.count} ${ledger.count === 1 ? 'entry' : 'entries'}` })),
    ],
  });
}
