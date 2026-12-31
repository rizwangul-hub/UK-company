import PDFDocument from 'pdfkit';

export const reportColors = {
  navy: '173443',
  teal: '087F73',
  ink: '203646',
  muted: '526578',
  border: 'D6E3E8',
  stripe: 'F4F8FA',
  tealLight: 'E6F3F1',
  blue: '284A69',
  blueLight: 'EAF1F8',
  green: '16634C',
  greenLight: 'E9F5EE',
  red: 'A1283D',
  redLight: 'FCEEF1',
  redRow: 'F9CDD3', // a whole table row, so stronger than the light tones
  greenRow: 'C3E9CF',
  amber: '855713',
  amberLight: 'FFF4DE',
  white: 'FFFFFF',
};

export const gbpNumberFormat = '"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00';
export const reportSum = (column, first, last) =>
  last >= first ? { formula: `SUM(${column}${first}:${column}${last})` } : 0;
const argb = color => ({ argb: 'FF' + color });
const fill = color => ({ type: 'pattern', pattern: 'solid', fgColor: argb(color) });

/** "SAFETY_COMPLIANCE" -> "Safety compliance". Normal text is returned unchanged. */
export const plainLabel = (value) => {
  const text = String(value ?? '');
  if (!/^[A-Z]{4,}$|^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(text)) return text;
  const words = text.toLowerCase().replaceAll('_', ' ').replace(/^hmo\b/, 'HMO');
  return words[0].toUpperCase() + words.slice(1);
};

/** "2026-09" -> "Sep 2026" (the built-in UK format gives "Sept"). */
export const shortMonth = (key) => {
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [year, month] = String(key).split('-');
  return names[Number(month) - 1] ? `${names[Number(month) - 1]} ${year}` : String(key);
};

// Works out the few formula shapes these reports use: SUM(A1:A9), C5+D5, C5-E5, G4*12 and MAX(0, H4-I4).
const formulaResult = (sheet, formula) => {
  const read = (address) => {
    const { value, result } = sheet.getCell(address);
    if (value && typeof value === 'object') return result ?? formulaResult(sheet, value.formula || '0');
    return Number(value) || 0;
  };
  const range = /^SUM\(([A-Z]+)(\d+):\1(\d+)\)$/.exec(formula);
  if (range) {
    let sum = 0;
    for (let row = Number(range[2]); row <= Number(range[3]); row++) sum += read(range[1] + row);
    return sum;
  }
  const max = /^MAX\(0, ?([A-Z]+\d+)-([A-Z]+\d+)\)$/.exec(formula);
  if (max) return Math.max(0, read(max[1]) - read(max[2]));
  const minus = /^([A-Z]+\d+)-([A-Z]+\d+)$/.exec(formula);
  if (minus) return read(minus[1]) - read(minus[2]);
  if (!/^[A-Z0-9.]+([+*][A-Z0-9.]+)*$/.test(formula)) return undefined;
  return formula.split('+').reduce((sum, term) =>
    sum + term.split('*').reduce((product, part) => product * (/^[A-Z]/.test(part) ? read(part) : Number(part)), 1), 0);
};

/**
 * Save a workbook with every formula's answer stored beside it. Without this, totals look
 * empty or zero in Excel's Protected View, phone previews and email previews.
 */
export const writeReportWorkbook = (workbook) => {
  workbook.calcProperties.fullCalcOnLoad = true;
  for (const sheet of workbook.worksheets) {
    sheet.eachRow((row) => row.eachCell((cell) => {
      // cell.result, not cell.value.result: the second one leaves out an answer of 0.
      if (cell.master !== cell || !cell.value?.formula || cell.result !== undefined) return;
      const result = formulaResult(sheet, cell.value.formula);
      if (Number.isFinite(result)) cell.value = { formula: cell.value.formula, result: Math.round(result * 100) / 100 };
    }));
  }
  return workbook.xlsx.writeBuffer();
};

/** "Period: 2026-06" -> "Period: Jun 2026" in a stored description. */
export const friendlyText = (value) =>
  String(value ?? '').replace(/(Period:|Invoice -|Receipt -) (\d{4}-\d{2})(?![\d-])/g, (_, label, month) => `${label} ${shortMonth(month)}`);

// Width available to a cell, counting the columns merged into it.
const cellWidth = (sheet, row, column) => {
  const { master } = row.getCell(column);
  let width = 0;
  for (let c = column; c <= sheet.columnCount && row.getCell(c).master === master; c++) width += sheet.getColumn(c).width || 9;
  return width;
};

// Style existing rows in place so export formulas and references stay intact.
export function styleReportBand(sheet, rowNumber, variant, columnCount = sheet.columnCount) {
  const row = sheet.getRow(rowNumber);
  const isTitle = variant === 'title';
  const isTotal = variant === 'total';
  const background = isTitle ? reportColors.navy : isTotal ? reportColors.blueLight : reportColors.tealLight;
  row.height = Math.max(row.height || 0, isTitle ? 30 : 24);
  for (let index = 1; index <= columnCount; index++) {
    const cell = row.getCell(index);
    if (cell.value === '') cell.value = null;
    cell.fill = fill(background);
    cell.font = {
      ...cell.font, name: 'Calibri', bold: true, size: isTitle ? 15 : 11,
      color: argb(isTitle ? reportColors.white : reportColors.navy),
    };
    const isLeft = !cell.alignment?.horizontal || cell.alignment.horizontal === 'left';
    cell.alignment = { ...(isLeft && { horizontal: 'left', indent: 1 }), ...cell.alignment, vertical: 'middle', wrapText: true };
    // findCell, not getCell: getCell would create the next row and shift everything added after it.
    const isTall = sheet.findCell(rowNumber + 1, index)?.master === cell.master;
    if (typeof cell.value === 'string' && cell.master === cell && !isTall) {
      // Bold headings need about 15% more room than plain text.
      const lines = Math.ceil((cell.value.length * (isTitle ? 1.5 : 1.15)) / Math.max(4, cellWidth(sheet, row, index) - 2));
      row.height = Math.max(row.height, Math.min(4, lines) * (isTitle ? 20 : 15) + 6);
    }
  }
}

export function configureReportSheet(sheet, { freezeRows = 0, headerRow, lastDataRow } = {}) {
  const columnCount = sheet.columnCount;
  sheet.properties.tabColor = argb(reportColors.teal);
  sheet.views = [freezeRows
    ? { state: 'frozen', ySplit: freezeRows, showGridLines: false }
    : { showGridLines: false }];
  sheet.pageSetup = {
    ...sheet.pageSetup, orientation: columnCount > 6 ? 'landscape' : 'portrait',
    paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.3, footer: 0.3 },
    ...(headerRow ? { printTitlesRow: `${headerRow}:${headerRow}` } : {}),
  };
  sheet.headerFooter.oddFooter = '&L&8Confidential&R&8Page &P of &N';
  if (headerRow && lastDataRow >= headerRow) {
    sheet.autoFilter = {
      from: { row: headerRow, column: 1 },
      to: { row: lastDataRow, column: columnCount },
    };
  }
}

export function styleReportRows(sheet, first, last, { currencyColumns = [] } = {}) {
  // Put a money column's heading above its figures.
  for (const column of first > 1 ? currencyColumns : []) {
    const heading = sheet.getCell(first - 1, column);
    if (!heading.alignment?.horizontal || heading.alignment.horizontal === 'left') {
      heading.alignment = { ...heading.alignment, horizontal: 'right', indent: 1 };
    }
  }
  for (let number = first; number <= last; number++) {
    const row = sheet.getRow(number);
    let lines = 1;
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      if (cell.value === '') cell.value = null;
      cell.fill = fill((number - first) % 2 === 0 ? reportColors.white : reportColors.stripe);
      cell.font = { name: 'Calibri', size: 11, color: argb(reportColors.ink), ...cell.font };
      cell.alignment = {
        ...(typeof cell.value === 'string' && (cell.alignment?.horizontal || 'left') === 'left' && { horizontal: 'left', indent: 1 }),
        ...cell.alignment, vertical: 'middle', wrapText: true,
      };
      if (currencyColumns.includes(column)) {
        cell.numFmt = gbpNumberFormat;
        cell.alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
      }
      if (typeof cell.value === 'string') {
        const charsPerLine = Math.max(6, Math.floor((sheet.getColumn(column).width || 12) * 0.9));
        const estimate = cell.value.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
        lines = Math.max(lines, estimate);
      }
    });
    row.height = Math.max(row.height || 0, Math.min(405, 14 * lines + 6));
  }
}

/** Colour a whole table row red or green. */
export function fillReportRow(sheet, rowNumber, tone, columnCount) {
  for (let index = 1; index <= columnCount; index++) sheet.getCell(rowNumber, index).fill = fill(reportColors[`${tone}Row`]);
}

export function styleStatusCell(cell, tone) {
  if (!tone) return;
  cell.fill = fill(reportColors[tone + 'Light']);
  cell.font = { ...cell.font, bold: true, color: argb(reportColors[tone]) };
}

const hex = color => '#' + reportColors[color];
const display = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[–—]/g, '-').trim() || '-';

/**
 * Shared A4 landscape layout. Coordinates and row heights are managed here so
 * PDFKit never has to start a page while drawing a table cell or footer.
 * A table with an anchor can be opened from a row with the same goTo; that row then shows its page number at the end.
 * A section with bookmark is listed in the side panel of the PDF, with its anchored tables under it.
 */
export function renderReportPdf({ title, sections }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, info: { Title: title, Author: 'PIXX Property' } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const margin = 30;
    const width = doc.page.width - 2 * margin;
    const limit = doc.page.height - 55;
    const pageSections = [];
    const anchorPages = new Map();
    const pageLinks = [];
    let bookmark = null;
    let y = margin;

    const font = (size, color = 'ink', bold = false) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(hex(color));
    const write = (value, x, top, textWidth, height, align = 'left') =>
      doc.text(display(value), x, top, { width: textWidth, height, align, ellipsis: true, lineGap: 1 });
    const divider = at => doc.strokeColor(hex('border')).lineWidth(0.6).moveTo(margin, at).lineTo(margin + width, at).stroke();

    const header = (section, continued = false) => {
      pageSections.push(section.company);
      doc.rect(0, 0, doc.page.width, 6).fill(hex('teal'));
      let x = margin;
      if (section.logo) {
        try {
          doc.image(section.logo, margin, margin + 2, { fit: [46, 44], align: 'center', valign: 'center' });
          x += 58;
        } catch {
          // The document is still readable when an optional logo is unavailable.
        }
      }
      const metaWidth = 212;
      const titleWidth = margin + width - x - metaWidth - 16;
      font(9, 'teal', true);
      write(section.company, x, margin, titleWidth, 13);
      const heading = display(continued ? `${section.title} (continued)` : section.title);
      let size = continued ? 13 : 20;
      font(size, 'navy', true);
      while (size > 11 && doc.widthOfString(heading) > titleWidth - 12) font(--size, 'navy', true);
      write(heading, x, margin + 14, titleWidth, 28);
      if (section.subtitle) {
        font(8.5, 'muted');
        write(section.subtitle, x, margin + 38, titleWidth, 12);
      }
      font(9, 'muted');
      for (const [index, detail] of (section.details || []).entries()) {
        write(detail, margin + width - metaWidth, margin + index * 14, metaWidth, 13, 'right');
      }
      y = margin + 54;
      divider(y);
      y += 10;
    };

    const metricCards = metrics => {
      if (!metrics?.length) return;
      const gap = 9;
      const cardWidth = (width - (metrics.length - 1) * gap) / metrics.length;
      for (const [index, { label, value, tone = 'teal' }] of metrics.entries()) {
        const x = margin + index * (cardWidth + gap);
        doc.roundedRect(x, y, cardWidth, 46, 6).fill(hex(tone + 'Light'));
        font(8, 'muted', true);
        write(label, x + 9, y + 7, cardWidth - 18, 12);
        font(14, tone, true);
        if (doc.widthOfString(display(value)) > cardWidth - 18) font(11, tone, true);
        write(value, x + 9, y + 23, cardWidth - 18, 18);
      }
      y += 58;
    };

    const table = (section, definition) => {
      const { columns, heading, note, total, empty = 'No records to display.' } = definition;
      // A row is a list of values, or { style, cells, fill } for a heading, a total or a coloured row inside the table.
      const rows = definition.rows.map((row) => (Array.isArray(row) ? row : row.cells));
      const styles = definition.rows.map((row) => row.style);
      const fills = definition.rows.map((row) => (Array.isArray(row) ? undefined : row.fill)); // a plain list has its own fill()
      const weight = columns.reduce((sum, col) => sum + col.width, 0);
      const widths = columns.map(col => width * col.width / weight);
      const headingHeight = 20;
      const headerHeight = 21;
      const lineHeight = 9;
      const pad = columns.some((column) => column.compact) ? 3 : 5;
      const noteHeight = note ? Math.max(14, font(8).heightOfString(note, { width, lineGap: 1 }) + 4) : 0;
      const padY = definition.dense ? 3 : 5;

      const rowHeight = values => {
        font(8);
        const needed = values.reduce((height, value, index) => {
          if (columns[index].compact && columns[index].align === 'right') return height; // shrunk to one line
          const text = display(value);
          const cellHeight = doc.heightOfString(text, { width: widths[index] - 2 * pad, lineGap: 1 });
          return Math.max(height, cellHeight);
        }, lineHeight);
        return Math.min(82, Math.max(definition.dense ? 15 : 19, needed + 2 * padY));
      };
      const drawHeader = (continued = false) => {
        // The page title already says it when the table has the same name.
        if (continued || heading !== section.title) {
          font(12, 'navy', true);
          write(continued ? `${heading} (continued)` : heading, margin, y, width, 20);
          y += headingHeight;
        }
        if (note && !continued) {
          font(8, 'muted');
          write(note, margin, y - 3, width, noteHeight);
          y += noteHeight;
        }
        doc.roundedRect(margin, y, width, headerHeight, 4).fill(hex('navy'));
        let x = margin;
        columns.forEach((column, i) => {
          font(8, 'white', true);
          for (let size = 7.5; size >= 5.5 && doc.widthOfString(display(column.label)) > widths[i] - 2 * pad; size -= 0.5) font(size, 'white', true);
          write(column.label, x + pad, y + 7, widths[i] - 2 * pad, headerHeight - 8, column.align);
          x += widths[i];
        });
        y += headerHeight;
      };
      const drawRow = (values, index, height, isTotal = false, isHeading = false) => {
        doc.rect(margin, y, width, height).fill(hex(isTotal ? 'tealLight' : isHeading ? 'blueLight' : fills[index] ? `${fills[index]}Row` : index % 2 ? 'stripe' : 'white'));
        let x = margin;
        values.forEach((value, i) => {
          const column = columns[i];
          if ((isTotal || isHeading || styles[index]) && value === '') {
            x += widths[i];
            return;
          }
          const isBlank = value === '-';
          const tone = isBlank ? 'muted' : column.tone ? column.tone(value) : 'ink';
          font(8, tone, isTotal || isHeading || Boolean(column.tone));
          if (column.align === 'right' && doc.widthOfString(display(value)) > widths[i] - 2 * pad) {
            // Shrink a long amount until it fits, so a figure is never cut off.
            for (let size = 7; size >= 5; size -= 0.5) {
              font(size, tone, isTotal || Boolean(column.tone));
              if (doc.widthOfString(display(value)) <= widths[i] - 2 * pad) break;
            }
          }
          write(value, x + pad, y + padY, widths[i] - 2 * pad, height - 2 * padY + 2, column.align);
          x += widths[i];
        });
        y += height;
        divider(y);
      };
      const newPage = () => {
        doc.addPage();
        header(section, true);
      };
      // Keep a short table in one piece; a long one, or one that may flow over the page, only needs room to begin.
      const allRows = total && rows.length ? [...rows, total] : rows;
      const needed = rows.length > 0 && rows.length <= (definition.flow ? 3 : 12)
        ? allRows.reduce((sum, row) => sum + rowHeight(row), 0)
        : rows.length ? rowHeight(rows[0]) * (definition.flow ? 3 : 1) : 34;
      if (y + headingHeight + noteHeight + headerHeight + needed > limit) newPage();
      if (definition.anchor) {
        anchorPages.set(definition.anchor, pageSections.length);
        doc.addNamedDestination(definition.anchor, 'XYZ', 0, y - 6, null);
        bookmark?.addItem(display(heading));
      }
      drawHeader();
      if (!rows.length) {
        doc.rect(margin, y, width, 34).fill(hex('stripe'));
        font(9, 'muted');
        write(empty, margin + pad, y + 10, width - pad * 2, 15);
        y += 34;
      }
      rows.forEach((values, index) => {
        const height = rowHeight(values);
        if (y + height > limit) {
          newPage();
          drawHeader(true);
        }
        const { goTo } = definition.rows[index];
        if (goTo) pageLinks.push({ goTo, page: pageSections.length - 1, top: y, height });
        drawRow(values, index, height, ['total', 'grand'].includes(styles[index]), styles[index] === 'heading');
      });
      if (total && rows.length) {
        const height = rowHeight(total);
        if (y + height > limit) {
          newPage();
          drawHeader(true);
        }
        drawRow(total, 0, height, true);
      }
      y += 20;
    };

    sections.forEach((section, index) => {
      if (index > 0) doc.addPage();
      header(section);
      bookmark = section.bookmark ? doc.outline.addItem(section.title) : null;
      metricCards(section.metrics);
      for (const definition of section.tables) table(section, definition);
    });

    const { start, count } = doc.bufferedPageRange();
    for (const { goTo, page, top, height } of pageLinks) {
      doc.switchToPage(start + page);
      doc.goTo(margin, top, width, height, goTo);
      font(8, 'teal', true);
      write(anchorPages.get(goTo), margin + width - 60, top + 3, 55, height - 4, 'right');
    }
    for (let index = start; index < start + count; index++) {
      doc.switchToPage(index);
      const footer = doc.page.height - 33;
      divider(footer - 4);
      font(8, 'muted');
      write(`${pageSections[index - start]} | Confidential`, margin, footer + 3, width - 90, 13);
      write(`Page ${index - start + 1} of ${count}`, margin + width - 90, footer + 3, 90, 13, 'right');
    }
    doc.end();
  });
}
