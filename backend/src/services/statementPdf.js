import fs from 'fs';
import PDFDocument from 'pdfkit';

/**
 * The one page design for every ledger PDF: logo, centred title and details, period and totals,
 * then a plain table with grey lines. A4 portrait. A minus amount is shown in brackets.
 */

export const pounds = (value) => {
  const amount = Number(value) || 0;
  const text = `£${Math.abs(amount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return amount <= -0.005 ? `(${text})` : text;
};

const clean = (value) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[–—]/g, '-').trim();
const INK = '#111111';
const GREY = '#444444';
const SIZE = 9; // the table
const SMALL = 8;
const TEXT = 10.5; // the period and totals
const LINE = 19;
const MARGIN = 30;
const MAX_FIT = 88; // longer references are printed a little smaller

/**
 * columns: [{ label, width, align, fit }]; `fit` makes a column as wide as its longest text.
 * The other columns share the rest of the page in proportion to their widths.
 * rows: [{ cells, bold }]; a cell is text, or { text, sub } for a small second line.
 * before / after: [[label, value]] printed above and below the table; a number is shown as money.
 */
export const renderStatementPdf = ({ title, details, period, before, columns: shares, rows, after, notes = [], empty, logoPath }) => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, bufferPages: true, info: { Title: clean(title) } });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);

  const left = MARGIN;
  const width = doc.page.width - left * 2;
  const bottom = doc.page.height - 50;
  const font = (size, bold = false, color = INK) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
  const textOf = (cell) => clean(typeof cell === 'object' && cell ? cell.text : cell);
  const natural = (column, i) => {
    font(SIZE, true);
    const words = [column.label, ...rows.map((row) => textOf(row.cells[i]))];
    return Math.min(MAX_FIT, words.reduce((most, text) => Math.max(most, doc.widthOfString(text)), 0) + 7);
  };
  const fitted = shares.map((column, i) => (column.fit ? natural(column, i) : 0));
  const rest = width - fitted.reduce((sum, one) => sum + one, 0);
  const share = shares.reduce((sum, column) => sum + (column.fit ? 0 : column.width), 0);
  const columns = shares.map((column, i) => ({ ...column, width: column.fit ? fitted[i] : (column.width / share) * rest }));

  let y = 36;
  if (logoPath && fs.existsSync(logoPath)) {
    try {
      doc.image(logoPath, left, y, { fit: [120, 90] });
      y += 96;
    } catch { /* a damaged logo must not stop the statement */ }
  }
  font(20).text(clean(title), left, y, { width, align: 'center' });
  y = doc.y + 6;
  for (const [label, value] of details) {
    font(11).text(`${label}: ${clean(value)}`, left + 40, y, { width: width - 80, align: 'center' });
    y = doc.y + 3;
  }

  y += 16;
  font(TEXT).text('Period: ', left, y, { continued: true }).font('Helvetica-Bold').text(clean(period));
  y += LINE;
  const totals = (lines) => {
    for (const [label, value] of lines) {
      if (y > bottom - 16) { doc.addPage(); y = 36; }
      font(TEXT).text(label, left, y, { width: 260, lineBreak: false });
      font(TEXT, true).text(typeof value === 'number' ? pounds(value) : value, left + 260, y, { width: 110, align: 'right', lineBreak: false });
      y += LINE;
    }
  };
  totals(before);

  y += 8;
  font(17).text('Statement Transactions', left, y);
  y += 28;

  const drawRow = (cells, { bold = false, line = '#D0D0D0' } = {}) => {
    const parts = cells.map((cell, i) => {
      const { text, sub } = typeof cell === 'object' && cell ? cell : { text: cell };
      const column = columns[i];
      const isBold = bold || column.align === 'right';
      const inner = column.width - 6;
      let size = SIZE;
      font(size, isBold);
      // Shrink a long amount until it fits on one line. A long reference shrinks a little and then uses two lines.
      while (column.fit && size > (column.align === 'right' ? 5 : SMALL) && doc.widthOfString(clean(text)) > inner) { size -= 0.25; font(size, isBold); }
      const height = doc.heightOfString(clean(text) || ' ', { width: inner });
      return { text: clean(text), sub: clean(sub), isBold, size, height, subHeight: sub ? font(SMALL).heightOfString(clean(sub), { width: inner }) + 1 : 0 };
    });
    const height = Math.max(...parts.map((part) => part.height + part.subHeight)) + 10;
    if (y + height > bottom) {
      doc.addPage();
      y = 36;
      drawHeader();
    }
    let x = left;
    parts.forEach((part, i) => {
      const options = { width: columns[i].width - 6, align: columns[i].align || 'left' };
      font(part.size, part.isBold, part.isBold ? INK : GREY).text(part.text, x + 3, y + 5, options);
      if (part.sub) font(SMALL, false, '#777777').text(part.sub, x + 3, y + 6 + part.height, options);
      x += columns[i].width;
    });
    y += height;
    doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.6).strokeColor(line).stroke();
  };
  const drawHeader = () => drawRow(columns.map((column) => column.label), { bold: true, line: '#999999' });

  drawHeader();
  for (const row of rows) drawRow(row.cells, { bold: row.bold });
  if (!rows.length && empty) {
    font(TEXT, false, GREY).text(empty, left + 3, y + 8, { width });
    y += 24;
  }

  y += 12;
  if (y + after.length * LINE + 14 > bottom) { doc.addPage(); y = 36; }
  totals(after);
  if (notes.length) font(SIZE, false, '#666666').text(notes.map(clean).join('\n'), left, y + 2, { width });

  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page += 1) {
    doc.switchToPage(page);
    doc.page.margins.bottom = 0; // the footer sits below the text area
    font(SIZE, false, '#666666').text(`Page ${page + 1} of ${count}`, left, doc.page.height - 30, { width, align: 'right', lineBreak: false });
  }
  doc.end();
});
