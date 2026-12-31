import ExcelJS from 'exceljs';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from './reportExportService.js';
import { noteOf } from './monthlyReportService.js';
import { configureReportSheet, fillReportRow, gbpNumberFormat, renderReportPdf, styleReportBand, styleReportRows, writeReportWorkbook } from './reportPresentation.js';

const plainMoney = (value) => (value ? Number(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-');

/** Every table on its own sheet, with live formulas for the totals. */
export async function monthlyReportExcel(report) {
  const wb = new ExcelJS.Workbook();
  for (const table of report.tables) {
    const { columns, rows } = table;
    const note = noteOf(table);
    const sheet = wb.addWorksheet(table.sheet);
    const letter = (index) => sheet.getColumn(index + 1).letter;
    const hasMonths = columns.some((column) => column.sumOf && column.label === 'Total');
    sheet.columns = columns.map((column, i) => ({
      width: column.wide ? 60 : column.type === 'text' ? (i === 0 ? 44 : 32) : column.type === 'number' ? 11 : hasMonths ? 14.5 : 18,
    }));
    const title = `${table.title.toUpperCase()}${table.id === 'balance-sheet' ? ` AS AT ${formatUKDate(report.asAt)}` : ''}`;
    [title, `${report.companyName} | ${report.periodLabel} | GBP`, note].forEach((value, i) => {
      sheet.getCell(i + 1, 1).value = value || null;
      sheet.mergeCells(i + 1, 1, i + 1, columns.length);
    });
    styleReportBand(sheet, 1, 'title', columns.length);
    sheet.getCell('A3').font = { name: 'Calibri', italic: true, size: 10 };
    sheet.getCell('A3').alignment = { wrapText: true, vertical: 'middle' };
    const lineLength = sheet.columns.reduce((total, column) => total + column.width, 0);
    sheet.getRow(3).height = Math.max(note.length > 90 ? 32 : 18, Math.ceil(note.length / lineLength) * 15 + 3);

    const headerRow = 5;
    const first = headerRow + 1;
    const last = headerRow + rows.length;
    sheet.getRow(headerRow).values = columns.map((column) => column.label);
    styleReportBand(sheet, headerRow, 'header', columns.length);

    rows.forEach((row, r) => {
      const line = sheet.getRow(first + r);
      row.cells.forEach((value, c) => {
        const { type, sumOf } = columns[c];
        const cell = line.getCell(c + 1);
        if (type === 'text' || value === '') { cell.value = value === '' ? null : sanitizeCell(value); return; }
        let formula = null;
        if (row.sumRows && !row.skip?.includes(c)) formula = `SUM(${letter(c)}${first + row.sumRows[0]}:${letter(c)}${first + row.sumRows[1]})`;
        else if (row.addRows) formula = row.addRows.map(([sign, at], i) => `${sign < 0 ? '-' : i ? '+' : ''}${letter(c)}${first + at}`).join('');
        else if (row.minus?.[0] === c) formula = `${letter(row.minus[1])}${line.number}-${letter(row.minus[2])}${line.number}`;
        else if (sumOf) formula = `SUM(${letter(sumOf[0])}${line.number}:${letter(sumOf[1])}${line.number})`;
        cell.value = formula ? { formula, result: value } : value;
      });
    });
    const currencyColumns = columns.flatMap((column, i) => (column.type === 'money' ? [i + 1] : []));
    if (rows.length) styleReportRows(sheet, first, last, { currencyColumns });
    rows.forEach((row, r) => {
      if (row.fill) fillReportRow(sheet, first + r, row.fill, columns.length);
      if (row.style === 'heading') styleReportBand(sheet, first + r, 'header', columns.length);
      if (['total', 'grand'].includes(row.style)) styleReportBand(sheet, first + r, 'total', columns.length);
    });
    configureReportSheet(sheet, { freezeRows: headerRow, headerRow });
    if (hasMonths) sheet.views = [{ ...sheet.views[0], xSplit: columns.findIndex((column) => column.type !== 'text') }];

    if (table.id === 'balance-sheet') {
      const start = last + 2;
      sheet.getCell(start, 1).value = 'Checks (should be 0)';
      styleReportBand(sheet, start, 'header', 2);
      report.checks.forEach((check, i) => {
        sheet.getRow(start + 1 + i).values = [check.label, check.value];
      });
      styleReportRows(sheet, start + 1, start + report.checks.length);
      report.checks.forEach((check, i) => { sheet.getCell(start + 1 + i, 2).numFmt = check.type === 'money' ? gbpNumberFormat : '0'; });
    }
  }
  return Buffer.from(await writeReportWorkbook(wb));
}

export function monthlyReportPdf(report) {
  const table = (id) => report.tables.find((t) => t.id === id);
  // The PDF is narrower than the sheet: short headings, and the unit name alone where it says enough.
  const SHORT = { 'Gross rent (pm)': 'Gross', 'Agent fee': 'Fee', 'Net rent (pm)': 'Net', 'Due day': 'Due', 'Average per month paid': 'Average', Payments: 'Count' };
  const forPdf = (source) => {
    if (source.id !== 'rent-receipts') return source;
    const nameOf = ({ style, cells: [property, unit] }) => (style === 'grand' ? property : unit === 'No unit chosen' ? `${property}: no unit chosen` : unit);
    return {
      ...source,
      columns: [{ label: 'Unit', type: 'text' }, ...source.columns.slice(2)],
      rows: source.rows.map((row) => ({ style: row.style, cells: [nameOf(row), ...row.cells.slice(2)] })),
    };
  };
  const drawn = (source) => {
    const { title, columns, rows } = forPdf(source);
    const hasMonths = columns.some((column) => column.sumOf && column.label === 'Total');
    const money = hasMonths ? plainMoney : formatGBP;
    const firstWidth = columns[1]?.type === 'text' ? 128 : columns[0].label === 'Unit' ? 165 : hasMonths ? 138 : 190;
    return {
      heading: title,
      dense: true,
      note: [noteOf(source), hasMonths && 'All amounts are in pounds.'].filter(Boolean).join(' '),
      columns: columns.map((column, i) => ({
        label: (hasMonths && SHORT[column.label]) || column.label,
        align: column.type === 'text' ? 'left' : 'right',
        compact: hasMonths,
        width: column.wide ? 230 : column.type === 'text' ? (i === 0 ? firstWidth : hasMonths ? 92 : 110) : column.type === 'number' ? (hasMonths ? 28 : 50) : hasMonths ? (column.sumOf ? 54 : SHORT[column.label] ? 39 : 47) : 90,
      })),
      rows: rows.map((row) => ({
        style: row.style,
        fill: row.fill,
        cells: columns.map((column, i) => {
          const value = row.cells[i];
          if (value === undefined || value === '') return '';
          return column.type === 'money' ? money(value) : value;
        }),
      })),
    };
  };
  const { totals } = report;
  const section = (title, ids, extra = {}) => ({
    title, company: report.companyName, logo: getCompanyLogoPath(report.companyId),
    details: [report.periodLabel, `Generated: ${formatUKDate(new Date())} | GBP`],
    tables: ids.map(table).filter(Boolean).map(drawn),
    ...extra,
  });
  const checks = {
    heading: 'Checks (should be 0)',
    dense: true,
    columns: [{ label: 'Check', width: 400 }, { label: 'Difference', width: 100, align: 'right' }],
    rows: report.checks.map((check) => [check.label, check.type === 'money' ? formatGBP(check.value) : check.value]),
  };
  const balance = section('Balance Sheet', ['balance-sheet', 'balance-movements'], { subtitle: `As at ${formatUKDate(report.asAt)}` });
  balance.tables.push(checks);
  if (report.single) {
    const [{ id, title }] = report.tables;
    return renderReportPdf({ title, sections: [id === 'balance-sheet' ? balance : section(title, [id])] });
  }
  return renderReportPdf({
    title: 'Monthly Reports',
    sections: [
      section('Rent Summary', ['summary', 'summary-months'], {
        metrics: [
          { label: 'Rent received', value: formatGBP(totals.rent), tone: 'green' },
          { label: 'Running costs', value: formatGBP(totals.expenses), tone: 'red' },
          { label: 'Mortgage interest', value: formatGBP(totals.interest), tone: 'amber' },
          { label: 'Profit before tax', value: formatGBP(totals.profitBeforeTax), tone: 'teal' },
          { label: 'Profit after tax', value: formatGBP(totals.profitAfterTax), tone: 'teal' },
          { label: 'Cash at bank', value: formatGBP(totals.cash), tone: 'blue' },
        ],
      }),
      section('Profit and Loss', ['profit-and-loss']),
      balance,
      section('Rent Receipts', ['rent-receipts']),
      section('Mortgage Interest Payments', ['interest-payments']),
    ],
  });
}
