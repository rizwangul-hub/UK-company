import ExcelJS from 'exceljs';
import { linkFont, linkTo, tabNames } from './expenseLedgerService.js';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from './reportExportService.js';
import { configureReportSheet, gbpNumberFormat, renderReportPdf, styleReportBand, styleReportRows, writeReportWorkbook } from './reportPresentation.js';

const periodOf = (report) => `${formatUKDate(report.from)} to ${formatUKDate(report.to)}`;
const entriesText = (count) => `${count} ${count === 1 ? 'entry' : 'entries'}`;
const letterOf = (index) => String.fromCharCode(65 + index);
const CONTENTS_NOTE = 'Every ledger of the company for this period. The same entry is listed in each ledger it belongs to, so do not add the ledgers of different sections together.';

/** Cells of a line inside a ledger: the label under Details, the amounts in their own columns. */
const lineCells = (columns, label, amounts) => columns.map((column, i) => (i === 2 ? label : amounts[i] ?? ''));
/** Opening balance, received, paid and closing balance of one loan ledger. */
const loanFigures = (ledger) => ({ start: ledger.start, received: ledger.totals[5], paid: ledger.totals[6], amount: ledger.end });
const balanceAt = (columns) => columns.findIndex((column) => column.role === 'balance');

export function allLedgersPdf(report) {
  const section = (title, tables, extra = {}) => ({
    title, company: report.companyName, logo: getCompanyLogoPath(report.companyId), bookmark: true,
    details: [periodOf(report), `Generated: ${formatUKDate(new Date())} | GBP`], tables, ...extra,
  });
  const text = (label, width) => ({ label, width, align: 'left' });
  const number = (label, width) => ({ label, width, align: 'right' });
  const show = (value, { type }) => (value === null || value === '' ? '' : type === 'date' ? formatUKDate(value) : type === 'money' ? (value ? formatGBP(value) : '') : value);

  const tableOf = (group, ledger, index) => {
    const { columns } = group;
    const balance = balanceAt(columns);
    const cells = (row) => row.cells.map((value, i) => (i === balance ? formatGBP(value) : show(value, columns[i])));
    return {
      anchor: `${group.key}-${index}`, heading: ledger.name, note: ledger.note || undefined, dense: true, flow: true, empty: 'No entries in this period.',
      columns: columns.map((column) => (column.type === 'money' ? number(column.label, column.width) : text(column.label, column.width))),
      rows: [
        ...(ledger.start === null ? [] : [{ style: 'heading', cells: lineCells(columns, `Balance at ${formatUKDate(report.from)}`, { [balance]: formatGBP(ledger.start) }) }]),
        ...ledger.rows.map(cells),
      ],
      total: lineCells(columns, 'TOTAL', columns.map((column, i) => (i === balance ? formatGBP(ledger.end) : ledger.totals[i] === null ? '' : formatGBP(ledger.totals[i])))),
    };
  };

  // A loan report opens with its balances, and every line of them goes to its ledger.
  const loanRow = (label, { start, received, paid, amount }, position = '', check = '') => [label, ...[start, received, paid, amount].map((value) => formatGBP(value)), position, check];
  const loans = () => section(report.title, [{
    heading: 'Balances', note: `${report.note} Click a line to open its ledger.`, dense: true, empty: 'No entries.',
    columns: [text('Company', 185), number('Opening balance', 82), number('Received', 78), number('Paid', 78), number('Closing balance', 82), text('Who owes', 125), text('Their own records', 120)],
    rows: report.groups.flatMap((group) => [
      { style: 'heading', cells: [group.name, '', '', '', '', '', ''] },
      ...group.ledgers.map((ledger, i) => ({ style: 'link', goTo: `${group.key}-${i}`, cells: loanRow(ledger.name, loanFigures(ledger), ledger.position, ledger.check) })),
      ...(group.ledgers.length > 1 ? [{ style: 'total', cells: loanRow('Total', group.total) }] : []),
    ]),
  }]);

  return renderReportPdf({
    title: report.title || 'All Ledgers',
    sections: [
      ...(report.title ? [loans()] : [section('All Ledgers', [{
        heading: 'Contents', note: `${CONTENTS_NOTE} Click a line to open its ledger.`, dense: true, empty: 'No entries in this period.',
        columns: [text('Ledger', 330), number('Entries', 60), text('Figure', 150), number('Amount', 100), number('Page', 50)],
        rows: [
          { style: 'link', goTo: 'profit-and-loss', cells: ['Profit and Loss', '', 'Profit after tax', formatGBP(report.profitAndLoss.at(-1).amount), ''] },
          ...report.groups.filter((group) => group.ledgers.length).flatMap((group) => [
            { style: 'heading', cells: [group.name, '', '', '', ''] },
            ...group.ledgers.map((ledger, i) => ({ style: 'link', goTo: `${group.key}-${i}`, cells: [ledger.name, ledger.count, ledger.figure, formatGBP(ledger.end), ''] })),
            ...(group.ledgers.length > 1 ? [{ style: 'total', cells: ['', '', group.total.label, formatGBP(group.total.amount), ''] }] : []),
          ]),
        ],
      }]),
      section('Profit and Loss', [{
        anchor: 'profit-and-loss', heading: 'Profit and Loss', dense: true, note: 'Money received and paid in this period (cash basis).',
        columns: [text('Item', 480), number('Amount', 120)],
        rows: report.profitAndLoss.map(({ label, amount, style }) => ({ style: style || 'line', cells: [label, amount === null ? '' : formatGBP(amount)] })),
      }])]),
      ...report.groups.filter((group) => group.ledgers.length).map((group) => section(group.name, group.ledgers.map((ledger, i) => tableOf(group, ledger, i)), { subtitle: group.note })),
    ],
  });
}

export async function allLedgersExcel(report) {
  const wb = new ExcelJS.Workbook();
  const groups = report.groups.filter((group) => group.ledgers.length);
  const tabs = tabNames(groups.map((group) => group.name), ['Contents', 'Profit and Loss', 'History']);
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
  const moneyTotal = (sheet, row, columns) => columns.forEach((column) => {
    sheet.getCell(row, column).numFmt = gbpNumberFormat;
    sheet.getCell(row, column).alignment = { horizontal: 'right', vertical: 'middle', indent: 1 };
  });

  const contents = report.title ? start('Contents', report.title, [44, 18, 18, 18, 18, 30, 34], report.note) : start('Contents', 'All ledgers', [58, 12, 28, 20], CONTENTS_NOTE);
  contents.getCell('A3').font = { name: 'Calibri', italic: true, size: 10 };
  contents.getCell('A3').alignment = { wrapText: true, vertical: 'middle' };
  contents.getRow(3).height = 32;

  // The profit and loss, with its totals as live formulas.
  if (report.profitAndLoss) {
    const pnl = start('Profit and Loss', 'Profit and Loss', [58, 22], linkTo('Back to Contents', 'Contents'));
    pnl.getCell('A3').font = linkFont;
    pnl.getRow(5).values = ['Item', 'Amount'];
    styleReportBand(pnl, 5, 'header', 2);
    let first = 6;
    const totals = [];
    report.profitAndLoss.forEach(({ label, amount, style }, i) => {
      const at = 6 + i;
      let value = amount;
      if (label === 'Profit before tax') value = { formula: `B${totals[0]}-B${totals[1]}-B${totals[2]}`, result: amount };
      else if (label === 'Profit after tax') value = { formula: `B${at - 2}-B${at - 1}`, result: amount };
      else if (style === 'total') {
        value = { formula: at > first ? `SUM(B${first}:B${at - 1})` : '0', result: amount };
        totals.push(at);
      }
      pnl.getRow(at).values = [sanitizeCell(label), value];
      styleReportRows(pnl, at, at, { currencyColumns: [2] });
      if (style) styleReportBand(pnl, at, style === 'heading' ? 'header' : 'total', 2);
      if (style === 'heading') first = at + 1;
    });
    configureReportSheet(pnl, { freezeRows: 5, headerRow: 5 });
  }

  // One tab for each section, its ledgers one under the other.
  const places = groups.map((group, g) => {
    const { columns } = group;
    const count = columns.length;
    const balance = balanceAt(columns);
    const at = (role) => columns.findIndex((column) => column.role === role);
    const moneyColumns = columns.flatMap((column, i) => (column.type === 'money' ? [i + 1] : []));
    const sheet = start(tabs[g], group.name, columns.map(({ type, width }) => (type === 'date' ? 13 : type === 'money' ? 17 : Math.round(width / 4.6))), linkTo('Back to Contents', 'Contents'));
    sheet.getCell('A3').font = linkFont;
    let row = 5;
    const place = group.ledgers.map((ledger) => {
      const top = row;
      sheet.getCell(row, 1).value = sanitizeCell([ledger.name, ledger.note, entriesText(ledger.count)].filter(Boolean).join(' | '));
      sheet.mergeCells(row, 1, row, count);
      styleReportBand(sheet, row, 'title', count);
      sheet.getCell(row, 1).font = { ...sheet.getCell(row, 1).font, size: 12 };
      row += 1;
      sheet.getRow(row).values = columns.map((column) => column.label);
      styleReportBand(sheet, row, 'header', count);
      row += 1;
      const firstRow = row;
      if (ledger.start !== null) {
        sheet.getRow(row).values = lineCells(columns, `Balance at ${formatUKDate(report.from)}`, { [balance]: ledger.start }).map((value) => (value === '' ? null : value));
        row += 1;
      }
      const firstEntry = row;
      for (const { cells } of ledger.rows) {
        sheet.getRow(row).values = cells.map((value, i) => {
          if (i === balance) {
            const parts = [row > firstRow ? `${letterOf(i)}${row - 1}` : '', at('plus') < 0 ? '' : `+${letterOf(at('plus'))}${row}`, at('minus') < 0 ? '' : `-${letterOf(at('minus'))}${row}`];
            return { formula: parts.join('').replace(/^\+/, ''), result: value };
          }
          if (columns[i].type === 'date') return new Date(value);
          return columns[i].type === 'money' ? value || null : sanitizeCell(value);
        });
        sheet.getCell(row, 1).numFmt = 'dd/mm/yyyy';
        sheet.getCell(row, 1).alignment = { horizontal: 'left', indent: 1 };
        row += 1;
      }
      const last = row - 1;
      if (last >= firstRow) styleReportRows(sheet, firstRow, last, { currencyColumns: moneyColumns });
      if (ledger.start !== null) sheet.getRow(firstRow).font = { name: 'Calibri', size: 11, bold: true };
      sheet.getRow(row).values = columns.map((column, i) => {
        if (i === 0) return 'TOTAL';
        if (i === balance) return last >= firstRow ? { formula: `${letterOf(i)}${last}`, result: ledger.end } : ledger.end;
        if (column.type !== 'money') return null;
        return ledger.rows.length ? { formula: `SUM(${letterOf(i)}${firstEntry}:${letterOf(i)}${last})`, result: ledger.totals[i] } : 0;
      });
      styleReportBand(sheet, row, 'total', count);
      moneyTotal(sheet, row, moneyColumns);
      const totalRow = row;
      row += 2;
      const cell = (i, line) => `'${tabs[g]}'!${letterOf(i)}${line}`;
      const loan = report.title && [cell(balance, firstRow), cell(at('plus'), totalRow), cell(at('minus'), totalRow), cell(balance, totalRow)];
      return { top, loan, end: balance < 0 ? `${letterOf(at('plus'))}${totalRow}-'${tabs[g]}'!${letterOf(at('minus'))}${totalRow}` : `${letterOf(balance)}${totalRow}` };
    });
    configureReportSheet(sheet, { freezeRows: 3 });
    return place;
  });

  if (report.title) {
    contents.getRow(5).values = ['Company (click to open its ledger)', 'Opening balance', 'Received', 'Paid', 'Closing balance', 'Who owes', 'Their own records'];
    styleReportBand(contents, 5, 'header', 7);
    let line = 6;
    groups.forEach((group, g) => {
      contents.getRow(line).values = [group.name];
      styleReportBand(contents, line, 'header', 7);
      const firstRow = line + 1;
      group.ledgers.forEach((ledger, i) => {
        line += 1;
        const figures = Object.values(loanFigures(ledger));
        contents.getRow(line).values = [linkTo(ledger.name, tabs[g], `A${places[g][i].top}`), ...places[g][i].loan.map((formula, n) => ({ formula, result: figures[n] })), ledger.position, ledger.check || null];
      });
      styleReportRows(contents, firstRow, line, { currencyColumns: [2, 3, 4, 5] });
      for (let at = firstRow; at <= line; at++) contents.getCell(at, 1).font = linkFont;
      if (group.ledgers.length > 1) {
        const { start: opening, received, paid, amount } = group.total;
        line += 1;
        contents.getRow(line).values = ['Total', ...[opening, received, paid, amount].map((result, n) => ({ formula: `SUM(${letterOf(n + 1)}${firstRow}:${letterOf(n + 1)}${line - 1})`, result }))];
        styleReportBand(contents, line, 'total', 7);
        moneyTotal(contents, line, [2, 3, 4, 5]);
      }
      line += 1;
    });
    configureReportSheet(contents, { freezeRows: 5, headerRow: 5 });
    return Buffer.from(await writeReportWorkbook(wb));
  }

  contents.getRow(5).values = ['Ledger (click to open it)', 'Entries', 'Figure', 'Amount'];
  styleReportBand(contents, 5, 'header', 4);
  contents.getRow(6).values = [linkTo('Profit and Loss', 'Profit and Loss'), null, 'Profit after tax', { formula: `'Profit and Loss'!B${5 + report.profitAndLoss.length}`, result: report.profitAndLoss.at(-1).amount }];
  styleReportRows(contents, 6, 6, { currencyColumns: [4] });
  contents.getCell('A6').font = linkFont;
  let row = 7;
  groups.forEach((group, g) => {
    contents.getRow(row).values = [group.name];
    styleReportBand(contents, row, 'header', 4);
    const firstRow = row + 1;
    group.ledgers.forEach((ledger, i) => {
      row += 1;
      contents.getRow(row).values = [linkTo(ledger.name, tabs[g], `A${places[g][i].top}`), ledger.count, ledger.figure, { formula: `'${tabs[g]}'!${places[g][i].end}`, result: ledger.end }];
    });
    styleReportRows(contents, firstRow, row, { currencyColumns: [4] });
    for (let at = firstRow; at <= row; at++) contents.getCell(at, 1).font = linkFont;
    if (group.ledgers.length > 1) {
      row += 1;
      contents.getRow(row).values = [null, null, group.total.label, { formula: `SUM(D${firstRow}:D${row - 1})`, result: group.total.amount }];
      styleReportBand(contents, row, 'total', 4);
      moneyTotal(contents, row, [4]);
    }
    row += 1;
  });
  configureReportSheet(contents, { freezeRows: 5, headerRow: 5 });
  return Buffer.from(await writeReportWorkbook(wb));
}
