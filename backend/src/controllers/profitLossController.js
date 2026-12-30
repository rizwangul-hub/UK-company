import ExcelJS from 'exceljs';
import { apiSuccess, apiError } from '../utils/apiResponse.js';
import { calculateProfitAndLoss, classifyTransaction } from '../services/profitLossService.js';
import Transaction from '../models/Transaction.js';
import { getCompanyById } from '../config/companies.js';
import { round2 } from '../services/ledgerService.js';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from '../services/reportExportService.js';
import {
  configureReportSheet, gbpNumberFormat, renderReportPdf, reportSum, styleReportBand, styleReportRows, styleStatusCell, writeReportWorkbook,
} from '../services/reportPresentation.js';

const reportNumber = (value, digits = 2) => {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : (0).toFixed(digits);
};

// Figures stay plain numbers; text is quoted so commas or quotes in a name cannot shift the columns.
const csvCell = (value) =>
  typeof value === 'number' || /^-?\d+(\.\d+)?%?$/.test(String(value))
    ? value
    : `"${sanitizeCell(value).replace(/"/g, '""')}"`;

/**
 * GET /api/pnl
 * Retrieve complete multi-level Profit & Loss statement for the authenticated company.
 */
export const getProfitAndLossReport = async (req, res) => {
  try {
    const {
      propertyId,
      datePreset = 'THIS_YEAR',
      startDate,
      endDate,
      taxYear,
    } = req.query;

    const reportData = await calculateProfitAndLoss({
      companyId: req.companyId,
      propertyId: propertyId || null,
      datePreset,
      startDate: startDate || null,
      endDate: endDate || null,
      taxYear: taxYear || null,
    });

    const companyInfo = getCompanyById(req.companyId);

    return apiSuccess(res, {
      ...reportData,
      company: {
        id: req.companyId,
        name: companyInfo?.name || req.companyId.toUpperCase(),
        legalName: companyInfo?.legalName || '',
        currency: 'GBP',
        symbol: '£',
      },
    });
  } catch (error) {
    console.error('Error generating Profit and Loss report:', error);
    return apiError(res, 'Failed to generate Profit and Loss report', 500, error);
  }
};

/**
 * GET /api/pnl/summary
 * Fast lightweight endpoint designed for the Dashboard executive P&L card.
 */
export const getProfitLossSummary = async (req, res) => {
  try {
    const monthVal = req.query.month; // YYYY-MM
    let datePreset = 'THIS_MONTH';
    let startDate = null;
    let endDate = null;

    if (monthVal && /^\d{4}-(0[1-9]|1[0-2])$/.test(monthVal)) {
      datePreset = 'CUSTOM';
      const [y, m] = monthVal.split('-').map(Number);
      startDate = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0)).toISOString();
      endDate = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999)).toISOString();
    }

    const [currentReport, ytdReport] = await Promise.all([
      calculateProfitAndLoss({
        companyId: req.companyId,
        datePreset,
        startDate,
        endDate,
      }),
      calculateProfitAndLoss({
        companyId: req.companyId,
        datePreset: 'THIS_YEAR',
        includeComparison: false,
      }),
    ]);

    return apiSuccess(res, {
      companyId: req.companyId,
      currentPeriod: {
        label: currentReport.periodLabel,
        totalIncome: currentReport.summary.totalIncome,
        operatingExpenses: currentReport.summary.operatingExpenses,
        corporationTax: currentReport.summary.corporationTax,
        financeCosts: currentReport.summary.financeCosts,
        totalExpenses: currentReport.summary.totalExpenses,
        netResult: currentReport.summary.netResult,
        netProfit: currentReport.summary.netProfit,
        netLoss: currentReport.summary.netLoss,
        isProfit: currentReport.summary.isProfit,
        netProfitMargin: currentReport.summary.netProfitMargin,
      },
      comparison: currentReport.comparison,
      ytd: {
        totalIncome: ytdReport.summary.totalIncome,
        totalExpenses: ytdReport.summary.totalExpenses,
        netResult: ytdReport.summary.netResult,
        isProfit: ytdReport.summary.isProfit,
        netProfitMargin: ytdReport.summary.netProfitMargin,
      },
    });
  } catch (error) {
    console.error('Error fetching dashboard P&L summary:', error);
    return apiError(res, 'Failed to fetch P&L summary', 500, error);
  }
};

/**
 * PATCH /api/pnl/classify/:transactionId
 * Allows operator to manually classify or re-classify an unclassified transaction.
 */
export const updateTransactionClassification = async (req, res) => {
  try {
    const { transactionId } = req.params;
    const { classification, reason } = req.body;

    const allowed = [
      'INCOME',
      'OPERATING_EXPENSE',
      'FINANCE_COST',
      'CAPITAL_EXPENDITURE',
      'LIABILITY_LOAN',
      'INTERNAL_TRANSFER',
      'OWNER_EQUITY',
      'EXCLUDED_FROM_PNL',
      'NEEDS_REVIEW',
    ];

    if (!allowed.includes(classification)) {
      return apiError(res, `Invalid classification. Must be one of: ${allowed.join(', ')}`, 400);
    }

    const tx = await Transaction.findOne({
      _id: transactionId,
      companyId: req.companyId,
    });

    if (!tx) {
      return apiError(res, 'Transaction not found in active company context', 404);
    }

    const oldClassification = tx.accountingClassification || 'AUTO';
    tx.accountingClassification = classification;

    tx.auditHistory.push({
      action: 'EDITED',
      performedBy: req.user?._id || null,
      performedByName: req.user?.name || 'Operator',
      performedAt: new Date(),
      reason: reason || `Accounting classification changed from ${oldClassification} to ${classification}`,
      changes: {
        accountingClassification: {
          from: oldClassification,
          to: classification,
        },
      },
    });

    await tx.save();

    return apiSuccess(res, {
      message: 'Transaction classification updated successfully',
      transaction: tx,
    });
  } catch (error) {
    console.error('Error updating transaction classification:', error);
    return apiError(res, 'Failed to update transaction classification', 500, error);
  }
};

/**
 * GET /api/pnl/export/csv
 * Direct CSV download of the Profit & Loss statement.
 */
export const exportProfitLossCsv = async (req, res) => {
  try {
    const { propertyId, datePreset, startDate, endDate, taxYear } = req.query;
    const reportData = await calculateProfitAndLoss({
      companyId: req.companyId,
      propertyId: propertyId || null,
      datePreset: datePreset || 'THIS_YEAR',
      startDate: startDate || null,
      endDate: endDate || null,
      taxYear: taxYear || null,
    });

    const companyInfo = getCompanyById(req.companyId);
    const compName = companyInfo?.name || req.companyId.toUpperCase();

    const rows = [
      ['PROFIT & LOSS STATEMENT'],
      ['Company', compName],
      ['Reporting Period', reportData.periodLabel],
      ['Accounting Basis', reportData.basisLabel],
      ['Currency', 'GBP (£)'],
      ['Generated On', new Date().toISOString().slice(0, 10)],
      [],
      ['EXECUTIVE SUMMARY'],
      ['Total Operating Revenue (£)', reportNumber(reportData.summary.totalIncome)],
      ['Operating Expenses (£)', reportNumber(reportData.summary.operatingExpenses)],
      ['Finance Costs (Mortgage Interest) (£)', reportNumber(reportData.summary.financeCosts)],
      ['Profit Before Tax (£)', reportNumber(reportData.summary.profitBeforeTax)],
      ['Corporation Tax Paid (£)', reportNumber(reportData.summary.corporationTax)],
      ['Total Expenses Including Tax (£)', reportNumber(reportData.summary.totalExpenses)],
      ['Net Profit / Loss (£)', reportNumber(reportData.summary.netResult)],
      ['Net Profit Margin (%)', `${reportNumber(reportData.summary.netProfitMargin)}%`],
      [],
      ['SECTION 1: OPERATING REVENUE (INCOME)'],
      ['Category Head', 'Transaction Count', 'Total (£)'],
      ...reportData.breakdown.income.map((c) => [c.category, c.count, reportNumber(c.total)]),
      ['TOTAL INCOME', '', reportNumber(reportData.summary.totalIncome)],
      [],
      ['SECTION 2: OPERATING EXPENSES'],
      ['Category Head', 'Transaction Count', 'Total (£)'],
      ...reportData.breakdown.operatingExpenses.map((c) => [c.category, c.count, reportNumber(c.total)]),
      ['TOTAL OPERATING EXPENSES', '', reportNumber(reportData.summary.operatingExpenses)],
      [],
      ['SECTION 3: FINANCE COSTS'],
      ['Category / Property Head', 'Transaction Count', 'Total (£)'],
      ...reportData.breakdown.financeCosts.map((c) => [c.category, c.count, reportNumber(c.total)]),
      ['TOTAL FINANCE COSTS', '', reportNumber(reportData.summary.financeCosts)],
      [],
      ['SECTION 4: PROPERTY PROFITABILITY BREAKDOWN'],
      ['Property Name', 'Rental Income (£)', 'Other Income (£)', 'Operating Expenses (£)', 'Mortgage Interest (£)', 'Net Profit / Loss (£)', 'Margin (%)'],
      ...reportData.propertyProfitability.map((p) => [
        p.name,
        reportNumber(p.rentalIncome),
        reportNumber(p.otherIncome),
        reportNumber(p.operatingExpenses),
        reportNumber(p.financeCosts),
        reportNumber(p.netProfit),
        `${reportNumber(p.profitMargin)}%`,
      ]),
    ];

    if (reportData.companyUnallocated) {
      const u = reportData.companyUnallocated;
      rows.push([
        u.name,
        reportNumber(u.rentalIncome),
        reportNumber(u.otherIncome),
        reportNumber(u.operatingExpenses),
        reportNumber(u.financeCosts),
        reportNumber(u.netProfit),
        `${reportNumber(u.profitMargin)}%`,
      ]);
    }

    const csvContent = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${req.companyId}_Profit_and_Loss_${datePreset || 'Period'}.csv"`
    );
    return res.status(200).send(csvContent);
  } catch (error) {
    console.error('Error exporting P&L CSV:', error);
    return apiError(res, 'Failed to export CSV report', 500, error);
  }
};

/**
 * GET /api/pnl/export/excel
 * Download a professionally formatted multi-sheet Excel workbook.
 */
export const exportProfitLossExcel = async (req, res) => {
  try {
    const { propertyId, datePreset, startDate, endDate, taxYear } = req.query;
    const reportData = await calculateProfitAndLoss({
      companyId: req.companyId,
      propertyId: propertyId || null,
      datePreset: datePreset || 'THIS_YEAR',
      startDate: startDate || null,
      endDate: endDate || null,
      taxYear: taxYear || null,
    });

    const companyInfo = getCompanyById(req.companyId);
    const compName = companyInfo?.legalName || companyInfo?.name || req.companyId.toUpperCase();

    const { summary, breakdown } = reportData;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'PIXX UK Property Accounting';
    workbook.created = new Date();
    const percent = '0.0%';

    const addSheet = (name, title, widths) => {
      const sheet = workbook.addWorksheet(name);
      sheet.columns = widths.map((width) => ({ width }));
      sheet.addRow([title]);
      sheet.mergeCells(1, 1, 1, widths.length);
      styleReportBand(sheet, 1, 'title');
      sheet.addRow([`${compName} | ${reportData.periodLabel} | ${reportData.basisLabel} | GBP (£)`]);
      sheet.mergeCells(2, 1, 2, widths.length);
      sheet.getRow(2).height = 22;
      sheet.getCell('A2').font = { name: 'Calibri', size: 10, color: { argb: 'FF526578' } };
      sheet.getCell('A2').alignment = { vertical: 'middle', indent: 1 };
      sheet.addRow([]).height = 8;
      return sheet;
    };

    // Sheet 1: the statement itself
    const sheet1 = addSheet('P&L Statement', 'Profit & Loss', [56, 16, 22]);
    const addBlock = (heading, items, totalLabel, total) => {
      const header = sheet1.addRow([heading, 'Entries', 'Amount (£)']);
      styleReportBand(sheet1, header.number, 'header');
      header.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
      const first = header.number + 1;
      for (const item of items.length ? items : [{ category: 'None in this period', count: 0, total: 0 }]) {
        sheet1.addRow([sanitizeCell(item.category), item.count, item.total]).getCell(2).alignment = { horizontal: 'center' };
      }
      styleReportRows(sheet1, first, sheet1.rowCount, { currencyColumns: [3] });
      const totalRow = sheet1.addRow([totalLabel, null, total]);
      styleReportRows(sheet1, totalRow.number, totalRow.number, { currencyColumns: [3] });
      styleReportBand(sheet1, totalRow.number, 'total');
      sheet1.addRow([]).height = 10;
    };
    addBlock('Income', breakdown.income, 'Total income', summary.totalIncome);
    addBlock('Running costs', breakdown.operatingExpenses, 'Total running costs', summary.operatingExpenses);
    addBlock('Mortgage interest (by property)', breakdown.financeCosts, 'Total mortgage interest', summary.financeCosts);
    if (breakdown.corporationTax.length) addBlock('Corporation Tax', breakdown.corporationTax, 'Total Corporation Tax paid', summary.corporationTax);

    const resultHeader = sheet1.addRow(['Result', null, 'Amount (£)']);
    styleReportBand(sheet1, resultHeader.number, 'header');
    const resultStart = resultHeader.number + 1;
    sheet1.addRow(['Total income', null, summary.totalIncome]);
    sheet1.addRow(['Less: running costs and mortgage interest', null, round2(summary.operatingExpenses + summary.financeCosts)]);
    if (summary.corporationTax) {
      sheet1.addRow(['Profit before tax', null, summary.profitBeforeTax]);
      sheet1.addRow(['Less: Corporation Tax paid', null, summary.corporationTax]);
    }
    const netRow = sheet1.addRow([summary.isProfit ? 'Net profit' : 'Net loss', null, summary.netResult]);
    const marginRow = sheet1.addRow(['Profit margin', null, (summary.netProfitMargin || 0) / 100]);
    styleReportRows(sheet1, resultStart, marginRow.number, { currencyColumns: [3] });
    marginRow.getCell(3).numFmt = percent;
    netRow.font = { ...netRow.font, name: 'Calibri', bold: true, size: 12 };
    netRow.height = 24;
    for (let column = 1; column <= 3; column++) styleStatusCell(netRow.getCell(column), summary.isProfit ? 'green' : 'red');
    configureReportSheet(sheet1, { freezeRows: 3 });

    // Sheet 2: each property
    const sheet2 = addSheet('Property Profitability', 'Profit by Property', [40, 13, 16, 18, 18, 19, 22, 17, 22, 12]);
    sheet2.addRow([
      'Property', 'Postcode', 'Rent (£)', 'Other income (£)', 'Total income (£)', 'Running costs (£)',
      'Mortgage interest (£)', 'Total costs with tax (£)', 'Net profit / loss (£)', 'Margin',
    ]);
    const properties = [
      ...reportData.propertyProfitability,
      ...(reportData.companyUnallocated ? [{ ...reportData.companyUnallocated, name: 'Not linked to a property', postcode: '-' }] : []),
    ];
    for (const p of properties) {
      sheet2.addRow([
        sanitizeCell(p.name), p.postcode, p.rentalIncome, p.otherIncome, p.totalIncome,
        p.operatingExpenses, p.financeCosts, p.totalExpenses, p.netProfit, (p.profitMargin || 0) / 100,
      ]);
    }
    const lastProperty = 4 + properties.length;
    const moneyColumns2 = [3, 4, 5, 6, 7, 8, 9];
    styleReportBand(sheet2, 4, 'header');
    styleReportRows(sheet2, 5, lastProperty, { currencyColumns: moneyColumns2 });
    const total2 = sheet2.getRow(lastProperty + 1);
    total2.getCell(1).value = 'Total';
    for (const column of moneyColumns2) total2.getCell(column).value = reportSum(sheet2.getColumn(column).letter, 5, lastProperty);
    total2.getCell(10).value = (summary.netProfitMargin || 0) / 100;
    styleReportRows(sheet2, total2.number, total2.number, { currencyColumns: moneyColumns2 });
    styleReportBand(sheet2, total2.number, 'total');
    for (let row = 4; row <= total2.number; row++) {
      sheet2.getCell(row, 10).alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
      if (row > 4) sheet2.getCell(row, 10).numFmt = percent;
    }
    configureReportSheet(sheet2, { freezeRows: 4, headerRow: 4, lastDataRow: lastProperty });

    // Sheet 3: each month
    const sheet3 = addSheet('Monthly Trend', 'Month by Month', [18, 18, 20, 23, 18, 23, 14, 20]);
    sheet3.addRow([
      'Month', 'Income (£)', 'Running costs (£)', 'Mortgage interest (£)', 'Total costs with tax (£)', 'Net profit / loss (£)', 'Result', 'Total so far (£)',
    ]);
    for (const m of reportData.monthlyTrend) {
      sheet3.addRow([
        m.monthLabel, m.income, m.operatingExpenses, m.financeCosts, m.totalExpenses, m.netProfit, m.isProfit ? 'Profit' : 'Loss', m.ytdNetProfit,
      ]).getCell(7).alignment = { horizontal: 'center' };
    }
    const lastMonth = 4 + reportData.monthlyTrend.length;
    styleReportBand(sheet3, 4, 'header');
    sheet3.getCell('G4').alignment = { vertical: 'middle', horizontal: 'center' };
    styleReportRows(sheet3, 5, lastMonth, { currencyColumns: [2, 3, 4, 5, 6, 8] });
    reportData.monthlyTrend.forEach((m, index) => styleStatusCell(sheet3.getCell(index + 5, 7), m.isProfit ? 'green' : 'red'));
    const total3 = sheet3.getRow(lastMonth + 1);
    total3.getCell(1).value = 'Total';
    for (const column of [2, 3, 4, 5, 6]) total3.getCell(column).value = reportSum(sheet3.getColumn(column).letter, 5, lastMonth);
    styleReportRows(sheet3, total3.number, total3.number, { currencyColumns: [2, 3, 4, 5, 6] });
    styleReportBand(sheet3, total3.number, 'total');
    configureReportSheet(sheet3, { freezeRows: 4, headerRow: 4, lastDataRow: lastMonth });
    const buffer = await writeReportWorkbook(workbook);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${req.companyId}_Profit_and_Loss_${datePreset || 'Period'}.xlsx"`
    );

    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    console.error('Error exporting P&L Excel:', error);
    return apiError(res, 'Failed to export Excel report', 500, error);
  }
};

/**
 * GET /api/pnl/export/pdf
 * The same statement as a print-ready PDF.
 */
export const exportProfitLossPdf = async (req, res) => {
  try {
    const { propertyId, datePreset, startDate, endDate, taxYear } = req.query;
    const report = await calculateProfitAndLoss({
      companyId: req.companyId,
      propertyId: propertyId || null,
      datePreset: datePreset || 'THIS_YEAR',
      startDate: startDate || null,
      endDate: endDate || null,
      taxYear: taxYear || null,
    });
    const { summary, breakdown } = report;
    const company = getCompanyById(req.companyId);
    const money = (label, width = 90, tone) => ({ label, width, align: 'right', ...(tone && { tone: () => tone }) });
    const profitTone = (value) => (String(value).startsWith('-') ? 'red' : 'green');
    const categoryTable = (heading, first, items, total, tone, empty) => ({
      heading,
      columns: [{ label: first, width: 480 }, { label: 'Entries', width: 80, align: 'right' }, money('Amount', 140, tone)],
      rows: items.map((item) => [item.category, item.count, formatGBP(item.total)]),
      total: ['Total', '', formatGBP(total)],
      empty,
    });
    const properties = [
      ...report.propertyProfitability,
      ...(report.companyUnallocated ? [{ ...report.companyUnallocated, name: 'Not linked to a property' }] : []),
    ];
    const sum = (key) => formatGBP(round2(properties.reduce((total, p) => total + (p[key] || 0), 0)));
    const title = 'Profit & Loss';
    const buffer = await renderReportPdf({
      title,
      sections: [{
        title,
        subtitle: report.basisLabel,
        company: company?.legalName || company?.name || 'PIXX Property',
        logo: getCompanyLogoPath(req.companyId),
        details: [report.periodLabel, `Generated: ${formatUKDate(new Date())} | GBP`],
        metrics: [
          { label: 'Income', value: formatGBP(summary.totalIncome), tone: 'green' },
          { label: 'Running costs', value: formatGBP(summary.operatingExpenses), tone: 'red' },
          { label: 'Mortgage interest', value: formatGBP(summary.financeCosts), tone: 'amber' },
          ...(summary.corporationTax ? [{ label: 'Corporation Tax', value: formatGBP(summary.corporationTax), tone: 'amber' }] : []),
          { label: summary.isProfit ? 'Net profit' : 'Net loss', value: formatGBP(summary.netResult), tone: summary.isProfit ? 'teal' : 'red' },
          { label: 'Profit margin', value: `${reportNumber(summary.netProfitMargin, 1)}%`, tone: 'blue' },
        ],
        tables: [
          categoryTable('Income', 'Category', breakdown.income, summary.totalIncome, 'green', 'No income in this period.'),
          categoryTable('Running costs', 'Category', breakdown.operatingExpenses, summary.operatingExpenses, 'red', 'No running costs in this period.'),
          categoryTable('Mortgage interest', 'Property', breakdown.financeCosts, summary.financeCosts, 'red', 'No mortgage interest in this period.'),
          ...(breakdown.corporationTax.length ? [categoryTable('Corporation Tax (paid out of profit)', 'Category', breakdown.corporationTax, summary.corporationTax, 'red', '')] : []),
          {
            heading: summary.corporationTax ? 'Profit by property (after Corporation Tax)' : 'Profit by property',
            columns: [
              { label: 'Property', width: 230 }, money('Rent'), money('Other income'), money('Running costs'),
              money('Mortgage interest', 98), { ...money('Net profit / loss', 98), tone: profitTone }, money('Margin', 56),
            ],
            rows: properties.map((p) => [
              p.name, formatGBP(p.rentalIncome), formatGBP(p.otherIncome), formatGBP(p.operatingExpenses),
              formatGBP(p.financeCosts), formatGBP(p.netProfit), `${reportNumber(p.profitMargin, 1)}%`,
            ]),
            total: ['Total', sum('rentalIncome'), sum('otherIncome'), sum('operatingExpenses'), sum('financeCosts'), sum('netProfit'), ''],
            empty: 'No property activity in this period.',
          },
          {
            heading: summary.corporationTax ? 'Month by month (after Corporation Tax)' : 'Month by month',
            columns: [
              { label: 'Month', width: 150 }, money('Income'), money('Running costs'), money('Mortgage interest', 98),
              { ...money('Net profit / loss', 98), tone: profitTone }, money('Total so far', 98),
            ],
            rows: report.monthlyTrend.map((m) => [
              m.monthLabel, formatGBP(m.income), formatGBP(m.operatingExpenses), formatGBP(m.financeCosts), formatGBP(m.netProfit), formatGBP(m.ytdNetProfit),
            ]),
            total: ['Total', formatGBP(summary.totalIncome), formatGBP(summary.operatingExpenses), formatGBP(summary.financeCosts), formatGBP(summary.netResult), ''],
            empty: 'No monthly activity in this period.',
          },
        ],
      }],
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${req.companyId}_Profit_and_Loss_${datePreset || 'Period'}.pdf"`);
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    console.error('Error exporting P&L PDF:', error);
    return apiError(res, 'Failed to export PDF report', 500, error);
  }
};

export default {
  getProfitAndLossReport,
  getProfitLossSummary,
  updateTransactionClassification,
  exportProfitLossCsv,
  exportProfitLossExcel,
  exportProfitLossPdf,
};
