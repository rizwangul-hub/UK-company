import ExcelJS from 'exceljs';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from './reportExportService.js';
import { configureReportSheet, renderReportPdf, shortMonth, styleReportBand, styleReportRows, styleStatusCell, writeReportWorkbook } from './reportPresentation.js';

const STATUS = { SHORT: ['Short', 'red'], TIGHT: ['Tight', 'amber'], OK: ['OK', 'green'] };
const dayName = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const day = (date) => (date ? `${dayName(date)} ${formatUKDate(date)}` : '-');
const listOf = (events) => events.filter((e) => e.amount > 0).map((e) => `${e.name} ${formatGBP(e.amount)}`).join('; ') || '-';
const isIn = (e) => e.direction === 'IN';

/** The report's tables, used for both the Excel sheets and the PDF pages. */
export const cashFlowTables = (r) => {
  const text = (label, width, extra = {}) => ({ label, type: 'text', width, ...extra });
  const money = (label, width = 74) => ({ label, type: 'money', width });
  const days = {
    id: 'days', sheet: 'Day by Day', title: 'Day by day',
    note: 'Payments leave early in the morning and rent arrives later, so "Lowest" is the balance after payments and before rent. Days with no money moving are left out.',
    columns: [text('Date', 76), money('Opening', 62), money('Money out', 62), money('Lowest', 62), money('Money in', 62), money('Closing', 62), text('Status', 48), text('What goes out', 210), text('What comes in', 190)],
    rows: r.days.map((d) => [day(d.date), d.opening, d.mustPay, d.lowest, d.moneyIn, d.closing, STATUS[d.status]?.[0] || '-',
      listOf(d.events.filter((e) => !isIn(e) && !e.isFlexible)), listOf(d.events.filter(isIn))]),
  };
  const needed = {
    id: 'needed', sheet: 'Money Needed by Date', title: 'Money needed by date',
    note: 'The money must be in the bank by the evening of the working day before the payment.',
    columns: [text('Money in bank by', 80), text('Payment date', 80), money('Going out'), money('Balance before'), money('Left after'), money('Extra needed'), text('Status', 48), text('What is being paid', 300)],
    rows: r.payments.map((p) => [day(p.moneyBy), day(p.date), p.amount, p.before, p.left, p.extra, STATUS[p.status][0], listOf(p.events)]),
  };
  const collect = {
    id: 'collect', sheet: 'Rent to Collect', title: 'Rent to collect now', empty: 'No rent is overdue.',
    note: `Rent still owed on ${formatUKDate(r.collectAsAt)}. This old rent is not counted in the forecast, so collecting it is extra money.`,
    columns: [text('Property', 170), text('Tenant', 130), text('Phone', 85), money('Owed'), text('For the rent due', 200), text('Next rent expected', 125)],
    rows: r.collect.map((c) => [c.place, c.tenant, c.phone || '-', c.amount,
      c.unpaid.length ? c.unpaid.map((u) => `${formatUKDate(u.due)} (${formatGBP(u.amount)})`).join(', ') : 'Older balance',
      c.next ? `${formatUKDate(c.next.date)}: ${formatGBP(c.next.amount)}` : '-']),
    total: ['TOTAL', '', '', r.collectTotal, '', ''],
  };
  const months = {
    id: 'months', sheet: 'Month by Month', title: 'Month by month',
    note: 'Flexible payments can wait (for example card, storage and repairs). The last column shows the balance if they are paid as well.',
    columns: [text('Month', 90), money('Money in', 90), money('Must pay', 90), money('Flexible payments', 90), money('End balance', 90), money('After flexible payments', 110), { label: 'Short days', type: 'number', width: 60 }],
    rows: r.months.map((m) => [shortMonth(m.month), m.moneyIn, m.mustPay, m.flexible, m.closing, m.closingAll, m.shortDays]),
  };
  const every = {
    id: 'schedule', sheet: 'Every Payment and Rent', title: 'Every payment and rent',
    note: '"Normal date" is the usual day. "Bank date" moves it to a working day.',
    columns: [text('Normal date', 80), text('Bank date', 80), text('Name', 200), text('Type', 80), money('Money in'), money('Money out'), text('Remark', 170)],
    rows: r.days.flatMap((d) => d.events).map((e) => [day(e.normalDate), day(e.date), e.name, e.type, isIn(e) ? e.amount : '', isIn(e) ? '' : e.amount,
      [e.isFlexible && 'Flexible', e.isChanged && 'Changed for this month', e.received > 0 && `${formatGBP(e.received)} already received`].filter(Boolean).join(', ')]),
  };
  return { days, needed, collect, months, every };
};

const summaryLines = (r) => {
  const { nextPayment, lowest, lowestAll, extraNeeded, extraBy, shortDays } = r.summary;
  return [
    ['Bank balance', formatGBP(r.balance), `At the close of ${formatUKDate(r.balanceDate)}${r.balanceSource === 'TYPED' ? ' (typed in)' : ' (last bank entry in the system)'}`],
    ['Next payment', nextPayment ? formatGBP(nextPayment.amount) : '-', nextPayment ? day(nextPayment.date) : 'Nothing to pay in this period'],
    ['Lowest balance expected', lowest ? formatGBP(lowest.amount) : '-', lowest ? day(lowest.date) : ''],
    ['Extra money needed', formatGBP(extraNeeded), extraNeeded > 0 ? `In the bank by the evening of ${day(extraBy)}` : 'No payment day is short'],
    ['Payment days that are short', String(shortDays), `${r.cushion > 0 ? `"Tight" means less than ${formatGBP(r.cushion)} is left` : ''}`],
    ['Lowest if flexible payments are made too', lowestAll ? formatGBP(lowestAll.amount) : '-', lowestAll ? day(lowestAll.date) : ''],
    ['Rent to collect now', formatGBP(r.collectTotal), `${r.collect.length} ${r.collect.length === 1 ? 'property' : 'properties'}. Not counted in the forecast`],
    ...(r.lateDays ? [['Test', `Rent ${r.lateDays} days late`, 'Every rent is moved later to see what would happen']] : []),
  ];
};
const period = (r) => `${formatUKDate(r.balanceDate)} to ${formatUKDate(r.to)}`;

export async function cashFlowExcel(r) {
  const wb = new ExcelJS.Workbook();
  const { days, needed, collect, months, every } = cashFlowTables(r);
  const start = (name, title, columns, note) => {
    const sheet = wb.addWorksheet(name);
    sheet.columns = columns.map((column) => ({ width: column.type === 'text' ? Math.max(12, column.width / 4.6) : Math.max(13, column.width / 5) }));
    [title.toUpperCase(), `${r.companyName} | ${period(r)} | GBP`, note].forEach((value, i) => {
      sheet.getCell(i + 1, 1).value = value;
      sheet.mergeCells(i + 1, 1, i + 1, columns.length);
    });
    styleReportBand(sheet, 1, 'title', columns.length);
    sheet.getCell('A3').font = { name: 'Calibri', italic: true, size: 10 };
    sheet.getCell('A3').alignment = { wrapText: true, vertical: 'middle' };
    const lineLength = sheet.columns.reduce((total, column) => total + column.width, 0);
    sheet.getRow(3).height = Math.max(18, Math.ceil(note.length / lineLength) * 15 + 3);
    return sheet;
  };

  const summaryColumns = [{ type: 'text', width: 200 }, { type: 'text', width: 110 }, { type: 'text', width: 300 }];
  const summary = start('Summary', 'Cash flow report', summaryColumns, 'What must be paid, on which date, and whether the money will be there.');
  summaryLines(r).forEach((line, i) => { summary.getRow(5 + i).values = line; });
  styleReportRows(summary, 5, 4 + summaryLines(r).length);
  for (let i = 5; i < 5 + summaryLines(r).length; i++) summary.getCell(i, 2).font = { name: 'Calibri', size: 11, bold: true };
  configureReportSheet(summary);

  for (const table of [days, needed, collect, months, every]) {
    const { columns, total } = table;
    const sheet = start(table.sheet, table.title, columns, table.note);
    const header = 5;
    const first = header + 1;
    const last = header + table.rows.length;
    sheet.getRow(header).values = columns.map((column) => column.label);
    styleReportBand(sheet, header, 'header', columns.length);
    table.rows.forEach((row, i) => {
      const at = first + i;
      row.forEach((value, c) => {
        sheet.getCell(at, c + 1).value = columns[c].type === 'text' ? sanitizeCell(value) : value === '' ? null : value;
      });
      if (table === days) {
        // Live formulas, so a changed amount moves every later balance.
        if (i) sheet.getCell(at, 2).value = { formula: `F${at - 1}`, result: row[1] };
        sheet.getCell(at, 4).value = { formula: `B${at}-C${at}`, result: row[3] };
        sheet.getCell(at, 6).value = { formula: `D${at}+E${at}`, result: row[5] };
      }
    });
    const currencyColumns = columns.flatMap((column, i) => (column.type === 'money' ? [i + 1] : []));
    if (table.rows.length) styleReportRows(sheet, first, last, { currencyColumns });
    else sheet.getCell(first, 1).value = table.empty || 'No records to display.';
    const statusColumn = columns.findIndex((column) => column.label === 'Status') + 1;
    if (statusColumn) table.rows.forEach((row, i) => styleStatusCell(sheet.getCell(first + i, statusColumn), Object.values(STATUS).find(([label]) => label === row[statusColumn - 1])?.[1]));
    if (total && table.rows.length) {
      total.forEach((value, c) => { sheet.getCell(last + 1, c + 1).value = columns[c].type === 'money' ? { formula: `SUM(D${first}:D${last})`, result: value } : value || null; });
      styleReportRows(sheet, last + 1, last + 1, { currencyColumns });
      styleReportBand(sheet, last + 1, 'total', columns.length);
    }
    configureReportSheet(sheet, { freezeRows: header, headerRow: header });
  }
  return Buffer.from(await writeReportWorkbook(wb));
}

export function cashFlowPdf(r) {
  const { days, needed, collect, months } = cashFlowTables(r);
  const tone = (value) => Object.values(STATUS).find(([label]) => label === value)?.[1] || 'muted';
  const drawn = ({ title, note, columns, rows, total, empty }) => ({
    heading: title, note, empty, dense: true,
    columns: columns.map((column) => ({ label: column.label, width: column.width, align: column.type === 'text' ? 'left' : 'right', ...(column.label === 'Status' ? { tone } : {}) })),
    rows: rows.map((row) => row.map((value, c) => (columns[c].type === 'money' && value !== '' ? formatGBP(value) : value))),
    ...(total && rows.length ? { total: total.map((value, c) => (columns[c].type === 'money' ? formatGBP(value) : value)) } : {}),
  });
  const section = (title, tables, extra = {}) => ({
    title, company: r.companyName, logo: getCompanyLogoPath(r.companyId),
    details: [period(r), `Generated: ${formatUKDate(r.today)} | GBP`], tables: tables.map(drawn), ...extra,
  });
  const { nextPayment, lowest, extraNeeded, extraBy } = r.summary;
  return renderReportPdf({
    title: 'Cash Flow Report',
    sections: [
      section('Cash Flow Report', [
        collect, months,
      ], {
        ...(r.lateDays ? { subtitle: `Test: every rent ${r.lateDays} days late` } : {}),
        metrics: [
          { label: `Bank balance, ${formatUKDate(r.balanceDate)}`, value: formatGBP(r.balance), tone: 'blue' },
          { label: nextPayment ? `Next payment, ${formatUKDate(nextPayment.date)}` : 'Next payment', value: nextPayment ? formatGBP(nextPayment.amount) : '-', tone: 'amber' },
          { label: lowest ? `Lowest balance, ${formatUKDate(lowest.date)}` : 'Lowest balance', value: lowest ? formatGBP(lowest.amount) : '-', tone: lowest?.amount < 0 ? 'red' : 'green' },
          { label: extraBy ? `Extra needed by ${formatUKDate(extraBy)}` : 'Extra money needed', value: formatGBP(extraNeeded), tone: extraNeeded > 0 ? 'red' : 'green' },
          { label: 'Rent to collect now', value: formatGBP(r.collectTotal), tone: 'teal' },
        ],
      }),
      section('Day by Day', [days]),
      section('Money Needed by Date', [needed]),
    ],
  });
}
