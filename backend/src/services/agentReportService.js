import ExcelJS from 'exceljs';
import AgentExpense from '../models/AgentExpense.js';
import { getCompanyById } from '../config/companies.js';
import { getSettlementRows, sumTotals } from './agentService.js';
import { monthLabel } from './landlordStatementService.js';
import { formatGBP, formatUKDate, getCompanyLogoPath, sanitizeCell } from './reportExportService.js';
import { configureReportSheet, renderReportPdf, reportSum, styleReportBand, styleReportRows, writeReportWorkbook } from './reportPresentation.js';

const STATUS_LABELS = { PENDING: 'Pending', PARTIAL: 'Part paid', PAID: 'Paid', OVERDUE: 'Overdue', APPROVED: 'Approved', REJECTED: 'Rejected' };

export async function buildAgentReport(companyId, agent, { from, to } = {}) {
  const billingMonth = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  const [settlements, expenses] = await Promise.all([
    getSettlementRows(companyId, { agentId: agent._id, from, to }),
    AgentExpense.find({ companyId, agentId: agent._id, isDeleted: false, ...((from || to) && { billingMonth }) })
      .select('-receiptUrl')
      .populate('propertyId', 'name')
      .sort({ date: -1 })
      .lean(),
  ]);
  const company = getCompanyById(companyId);
  return {
    companyId,
    companyName: company?.legalName || company?.name || 'PIXX Property',
    agent,
    period: from || to ? `${from ? monthLabel(from) : 'Start'} to ${to ? monthLabel(to) : 'now'}` : 'All months',
    settlements,
    expenses,
    totals: sumTotals(settlements),
  };
}

/** Pending and rejected expenses are listed, but only approved ones count. */
const approvedExpenses = (report) =>
  report.expenses.filter((e) => e.status === 'APPROVED').reduce((sum, e) => sum + Math.round(e.amount * 100), 0) / 100;

function addTable(sheet, headerRow, headers, rows, currencyColumns, totalLabel = 'TOTAL', totals = {}) {
  sheet.getRow(headerRow).values = headers;
  styleReportBand(sheet, headerRow, 'header', headers.length);
  rows.forEach((values, i) => { sheet.getRow(headerRow + 1 + i).values = values; });
  const last = headerRow + rows.length;
  styleReportRows(sheet, headerRow + 1, last, { currencyColumns });
  const total = sheet.getRow(last + 1);
  total.getCell(1).value = totalLabel;
  for (const c of currencyColumns) {
    total.getCell(c).value = totals[c] ?? reportSum(sheet.getColumn(c).letter, headerRow + 1, last);
  }
  styleReportRows(sheet, last + 1, last + 1, { currencyColumns });
  styleReportBand(sheet, last + 1, 'total', headers.length);
  configureReportSheet(sheet, { freezeRows: headerRow, headerRow, lastDataRow: last });
}

export async function agentReportExcel(report) {
  const wb = new ExcelJS.Workbook();
  const intro = (sheet, title, widths) => {
    sheet.columns = widths.map((width) => ({ width }));
    sheet.getCell('A1').value = title;
    sheet.mergeCells(1, 1, 1, widths.length);
    styleReportBand(sheet, 1, 'title', widths.length);
    sheet.getCell('A2').value = `${report.companyName} | ${sanitizeCell(report.agent.fullName)} | ${report.period}`;
    sheet.mergeCells(2, 1, 2, widths.length);
  };

  const payments = wb.addWorksheet('Agent Payments');
  intro(payments, 'AGENT PAYMENTS', [12, 32, 24, 13, 14, 14, 14, 14, 14, 12]);
  addTable(payments, 4,
    ['Month', 'Property', 'Tenant', 'Due Date', 'Expected', 'Expenses', 'Net Due', 'Paid', 'Remaining', 'Status'],
    report.settlements.map((s) => [
      monthLabel(s.billingMonth), sanitizeCell(s.propertyName), sanitizeCell(s.tenantName), formatUKDate(s.dueDate),
      s.expected, s.expenses, s.net, s.paid, s.remaining, STATUS_LABELS[s.status],
    ]),
    [5, 6, 7, 8, 9]);

  const expenses = wb.addWorksheet('Agent Expenses');
  intro(expenses, 'AGENT EXPENSES', [13, 12, 32, 18, 40, 12, 14]);
  addTable(expenses, 4,
    ['Date', 'Month', 'Property', 'Category', 'Description', 'Status', 'Amount'],
    report.expenses.map((e) => [
      formatUKDate(e.date), monthLabel(e.billingMonth), sanitizeCell(e.propertyId?.name || 'Removed property'),
      sanitizeCell(e.category), sanitizeCell(e.description), STATUS_LABELS[e.status], e.amount,
    ]),
    [7],
    'TOTAL APPROVED',
    { 7: approvedExpenses(report) });

  return Buffer.from(await writeReportWorkbook(wb));
}

export function agentReportPdf(report) {
  const { agent, totals } = report;
  const title = `Agent Report: ${agent.fullName}`;
  const right = (label, width) => ({ label, width, align: 'right' });
  return renderReportPdf({
    title,
    sections: [{
      title,
      company: report.companyName,
      logo: getCompanyLogoPath(report.companyId),
      details: [report.period, [agent.phone, agent.email].filter(Boolean).join(' | '), `Generated: ${formatUKDate(new Date())} | GBP`].filter(Boolean),
      metrics: [
        { label: 'Expected', value: formatGBP(totals.expected), tone: 'blue' },
        { label: 'Approved expenses', value: formatGBP(totals.expenses), tone: 'amber' },
        { label: 'Paid by agent', value: formatGBP(totals.paid), tone: 'green' },
        { label: 'Remaining', value: formatGBP(totals.remaining), tone: 'red' },
      ],
      tables: [
        {
          heading: `Monthly payments (${report.settlements.length})`,
          columns: [
            { label: 'Month', width: 8 }, { label: 'Property', width: 22 }, { label: 'Tenant', width: 16 }, { label: 'Due', width: 10 },
            right('Expected', 11), right('Expenses', 11), right('Net due', 11), right('Paid', 11), right('Remaining', 11), { label: 'Status', width: 10 },
          ],
          rows: report.settlements.map((s) => [
            monthLabel(s.billingMonth), s.propertyName, s.tenantName, formatUKDate(s.dueDate),
            formatGBP(s.expected), formatGBP(s.expenses), formatGBP(s.net), formatGBP(s.paid), formatGBP(s.remaining), STATUS_LABELS[s.status],
          ]),
          total: ['Total', '', '', '', formatGBP(totals.expected), formatGBP(totals.expenses), formatGBP(totals.net), formatGBP(totals.paid), formatGBP(totals.remaining), ''],
          empty: 'No agent payments in this period.',
        },
        {
          heading: `Expenses (${report.expenses.length})`,
          columns: [
            { label: 'Date', width: 10 }, { label: 'Property', width: 22 }, { label: 'Category', width: 14 },
            { label: 'Description', width: 34 }, { label: 'Status', width: 10 }, right('Amount', 11),
          ],
          rows: report.expenses.map((e) => [
            formatUKDate(e.date), e.propertyId?.name || 'Removed property', e.category, e.description, STATUS_LABELS[e.status], formatGBP(e.amount),
          ]),
          total: ['Total approved', '', '', '', '', formatGBP(approvedExpenses(report))],
          empty: 'No agent expenses in this period.',
        },
      ],
    }],
  });
}
