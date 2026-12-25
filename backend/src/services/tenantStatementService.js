import ExcelJS from 'exceljs';
import fs from 'fs';
import PDFDocument from 'pdfkit';

/**
 * Statement of Account for one tenant or property, laid out like the Holdings statement:
 * logo, tenant details, totals, then Date / Reference / Description / Payee / Debit / Credit / Balance.
 * Money the tenant owes is shown in brackets. A property statement leaves the Payee column out.
 */

const DAY = 86400000;
const ukDate = (date) => {
  const [y, m, d] = new Date(date).toISOString().slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const pounds = (value) => `£${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const balanceText = (owed) => (owed > 0 ? `(${pounds(owed)})` : pounds(owed));
const noFormula = (value) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** The wording and figures both files share. */
const statementContent = ({ statement, summary, companyLegalName, companyName }) => {
  const { from, to, commission } = statement;
  const received = Math.round((summary.totalMoneyIn - commission) * 100) / 100;
  const closing = summary.closingBalance;
  return {
    landlord: companyLegalName || companyName,
    details: [
      ['Tenant', statement.tenantName],
      ['Tenant Address', statement.tenantAddress],
      ['Property', statement.properties.join('; ')],
      ['Landlord', companyLegalName || companyName],
      ['Date', ukDate(to)],
    ].filter(([, value]) => value),
    period: `From ${ukDate(from)} to ${ukDate(to)}`,
    startDate: new Date(new Date(from).getTime() - DAY),
    before: [
      [`Balance Forward at ${ukDate(from)}:`, summary.openingBalance, true],
      ['Total Rent Due for Period:', summary.totalMoneyOut],
      [`Total Amount Due at ${ukDate(to)}:`, Math.round((summary.openingBalance + summary.totalMoneyOut) * 100) / 100],
    ],
    after: [
      ['Total Payments Received in Period:', received],
      ...(commission ? [['Commission Kept by the Agent:', commission]] : []),
      [`${statement.leaseMissing ? 'Balance, Not Final (Lease Missing)' : closing < 0 ? 'Tenant in Credit' : 'Total Outstanding'} at ${ukDate(to)}:`, Math.abs(closing)],
    ],
  };
};

export const renderTenantStatementPdf = (reportData, logoPath) => new Promise((resolve, reject) => {
  const { statement, summary, entries } = reportData;
  const content = statementContent(reportData);
  const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: `Statement of Account - ${statement.tenantName || statement.properties[0] || ''}` } });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);

  const left = 36;
  const width = doc.page.width - left * 2;
  const bottom = doc.page.height - 50;
  const font = (size, bold = false, color = '#111111') => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
  const columns = [
    ['Date', 58], ['Reference', 102], ['Description', statement.hidePayee ? 223 : 139], ...(statement.hidePayee ? [] : [['Payee', 84]]), ['Debit', 44, 'right'], ['Credit', 46, 'right'], ['Balance', 50, 'right'],
  ].map(([label, size, align = 'left']) => ({ label, align, width: (size / 523) * width }));

  const firstMoney = columns.length - 3;
  const withPayee = (before, payee, after) => [...before, ...(statement.hidePayee ? [] : [payee]), ...after];

  let y = 36;
  if (fs.existsSync(logoPath)) {
    try {
      doc.image(logoPath, left, y, { fit: [120, 90] });
      y += 96;
    } catch { /* a damaged logo must not stop the statement */ }
  }
  font(19).text('Statement of Account', left, y, { width, align: 'center' });
  y = doc.y + 6;
  for (const [label, value] of content.details) {
    font(9.5).text(`${label}: ${value}`, left + 40, y, { width: width - 80, align: 'center' });
    y = doc.y + 3;
  }

  y += 16;
  font(9).text('Period: ', left, y, { continued: true }).font('Helvetica-Bold').text(content.period);
  y += 17;
  const totals = (lines) => {
    for (const [label, value, isBalance] of lines) {
      if (y > bottom - 16) { doc.addPage(); y = 36; }
      font(9).text(label, left, y, { width: 240, lineBreak: false });
      font(9, true).text(isBalance ? balanceText(value) : pounds(value), left + 240, y, { width: 90, align: 'right', lineBreak: false });
      y += 17;
    }
  };
  totals(content.before);

  y += 8;
  font(16).text('Statement Transactions', left, y);
  y += 27;

  const drawRow = (cells, { bold = false, line = '#D0D0D0' } = {}) => {
    const isBold = (i) => bold || i >= firstMoney;
    const height = Math.max(...cells.map((cell, i) => font(7.5, isBold(i)).heightOfString(cell || ' ', { width: columns[i].width - 6 }))) + 10;
    if (y + height > bottom) {
      doc.addPage();
      y = 36;
      drawHeader();
    }
    let x = left;
    cells.forEach((cell, i) => {
      font(7.5, isBold(i), isBold(i) ? '#111111' : '#444444')
        .text(cell, x + 3, y + 5, { width: columns[i].width - 6, align: columns[i].align });
      x += columns[i].width;
    });
    y += height;
    doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.6).strokeColor(line).stroke();
  };
  const drawHeader = () => drawRow(columns.map((c) => c.label), { bold: true, line: '#999999' });

  drawHeader();
  drawRow(withPayee([ukDate(content.startDate), '', 'Starting Balance'], '', ['', '', balanceText(summary.openingBalance)]), { bold: true });
  for (const row of entries) {
    drawRow(withPayee(
      [ukDate(row.date), row.voucherNo || '', row.description],
      row.payee ?? statement.tenantName,
      [row.moneyOut ? pounds(row.moneyOut) : '', row.moneyIn ? pounds(row.moneyIn) : '', balanceText(row.runningBalance)]
    ));
  }

  y += 12;
  if (y + content.after.length * 17 + 14 > bottom) { doc.addPage(); y = 36; }
  totals(content.after);
  font(7.5, false, '#666666').text([statement.note, 'Amounts in brackets are owed by the tenant.'].filter(Boolean).join('\n'), left, y + 2, { width });

  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page += 1) {
    doc.switchToPage(page);
    doc.page.margins.bottom = 0; // the footer sits below the text area
    font(7.5, false, '#666666').text(`Page ${page + 1} of ${count}`, left, doc.page.height - 30, { width, align: 'right', lineBreak: false });
  }
  doc.end();
});

export const renderTenantStatementExcel = async (reportData, logoPath) => {
  const { statement, summary, entries } = reportData;
  const content = statementContent(reportData);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = content.landlord;
  const sheet = workbook.addWorksheet('Statement of Account', {
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const withPayee = (before, payee, after) => [...before, ...(statement.hidePayee ? [] : [payee]), ...after];
  sheet.columns = withPayee([13, 24, 36], 26, [14, 14, 15]).map((width) => ({ width }));
  const balanceColumn = sheet.columns.length;
  const debitColumn = balanceColumn - 2;
  const [D, C, B] = [debitColumn, debitColumn + 1, balanceColumn].map((c) => sheet.getColumn(c).letter);
  const money = '"£"#,##0.00';
  const signed = '"£"#,##0.00;("£"#,##0.00);"£"0.00'; // owed is stored below zero and shown in brackets
  const line = (row, style, color) => {
    for (let c = 1; c <= balanceColumn; c += 1) sheet.getCell(row, c).border = { bottom: { style, color: { argb: color } } };
  };

  if (fs.existsSync(logoPath)) {
    const png = fs.readFileSync(logoPath);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const scale = Math.min(150 / w, 105 / h);
    if (scale > 0 && Number.isFinite(scale)) {
      sheet.addImage(workbook.addImage({ buffer: png, extension: 'png' }), { tl: { col: 0.1, row: 0.1 }, ext: { width: Math.round(w * scale), height: Math.round(h * scale) } });
    }
  }
  let r = 7;
  const centred = (text, size) => {
    sheet.mergeCells(r, 1, r, balanceColumn);
    const cell = sheet.getCell(r, 1);
    cell.value = text;
    cell.font = { size };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    r += 1;
  };
  sheet.getRow(r).height = 28;
  centred('Statement of Account', 18);
  for (const [label, value] of content.details) {
    if (`${label}: ${value}`.length > 120) sheet.getRow(r).height = 32;
    centred(`${label}: ${value}`, 11);
  }

  r += 1;
  const totals = (lines) => lines.map(([label, value, isBalance]) => {
    sheet.getCell(r, 1).value = label;
    const cell = sheet.getCell(r, 4);
    cell.value = isBalance && value ? -value : value;
    cell.numFmt = isBalance ? signed : money;
    cell.font = { bold: true };
    cell.alignment = { horizontal: 'right' };
    r += 1;
    return cell;
  });
  sheet.getCell(r, 1).value = { richText: [{ text: 'Period: ' }, { text: content.period, font: { bold: true } }] };
  r += 1;
  const [, dueCell, amountDueCell] = totals(content.before);

  r += 1;
  sheet.getCell(r, 1).value = 'Statement Transactions';
  sheet.getCell(r, 1).font = { size: 16 };
  sheet.getRow(r).height = 24;
  r += 1;
  const headerRow = r;
  withPayee(['Date', 'Reference', 'Description'], 'Payee', ['Debit', 'Credit', 'Balance']).forEach((label, i) => {
    const cell = sheet.getCell(r, i + 1);
    cell.value = label;
    cell.font = { bold: true };
    cell.alignment = { horizontal: i + 1 >= debitColumn ? 'right' : 'left' };
  });
  line(r, 'medium', 'FF999999');
  sheet.views = [{ showGridLines: false, state: 'frozen', ySplit: headerRow }];
  sheet.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;

  const addRow = (date, reference, description, payee, debit, credit, balance, bold) => {
    r += 1;
    sheet.getRow(r).values = withPayee([new Date(ukDate(date).split('/').reverse().join('-')), noFormula(reference), noFormula(description)], noFormula(payee), [debit || null, credit || null, balance]);
    sheet.getCell(r, 1).numFmt = 'dd/mm/yyyy';
    sheet.getCell(r, 1).alignment = { horizontal: 'left' };
    sheet.getCell(r, 3).alignment = { wrapText: true };
    sheet.getCell(r, debitColumn).numFmt = money;
    sheet.getCell(r, debitColumn + 1).numFmt = money;
    sheet.getCell(r, balanceColumn).numFmt = signed;
    if (bold) sheet.getRow(r).font = { bold: true };
    else sheet.getCell(r, balanceColumn).font = { bold: true };
    line(r, 'thin', 'FFD0D0D0');
  };
  const minus = (value) => (value ? -value : 0);
  addRow(content.startDate, '', 'Starting Balance', '', 0, 0, minus(summary.openingBalance), true);
  const first = r + 1;
  for (const row of entries) {
    addRow(row.date, row.voucherNo || '', row.description, row.payee ?? statement.tenantName, row.moneyOut, row.moneyIn,
      { formula: `${B}${r}-${D}${r + 1}+${C}${r + 1}`, result: minus(row.runningBalance) });
  }
  const last = r;
  r += 2;
  if (entries.length) dueCell.value = { formula: `SUM(${D}${first}:${D}${last})`, result: summary.totalMoneyOut };
  amountDueCell.value = { formula: `${dueCell.address}-${B}${first - 1}`, result: content.before[2][1] };
  totals(content.after);
  if (statement.note) {
    sheet.getCell(r, 1).value = statement.note;
    r += 1;
  }
  sheet.getCell(r, 1).value = 'Amounts in brackets are owed by the tenant.';
  sheet.getCell(r, 1).font = { italic: true, size: 9, color: { argb: 'FF666666' } };
  workbook.calcProperties.fullCalcOnLoad = true;
  return workbook.xlsx.writeBuffer();
};
