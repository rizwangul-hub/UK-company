import Property from '../models/Property.js';
import Unit from '../models/Unit.js';
import Mortgage from '../models/Mortgage.js';
import Account from '../models/Account.js';
import Category from '../models/Category.js';
import Transaction from '../models/Transaction.js';
import RentSchedule from '../models/RentSchedule.js';
import MortgagePayment from '../models/MortgagePayment.js';
import { round2 } from '../services/ledgerService.js';
import { withRentReceived } from '../services/rentBillService.js';
import { buildMonthlyReport, hideColumns } from '../services/monthlyReportService.js';
import { monthlyReportExcel, monthlyReportPdf } from '../services/monthlyReportExport.js';
import { buildExpenseLedgers, expenseLedgersExcel, expenseLedgersPdf } from '../services/expenseLedgerService.js';
import { emailReportFile } from '../services/reportEmailService.js';
import { calculateProfitAndLoss, classifyTransaction } from '../services/profitLossService.js';
import { apiSuccess, apiError } from '../utils/apiResponse.js';
import { getCompanyById, normalizeCompanyId } from '../config/companies.js';
import {
  buildLedgerReportData,
  generateExcelReport,
  generatePdfReport,
  generateLandlordRentStatementExcel,
} from '../services/reportExportService.js';
import {
  getConsolidatedGroupOverviewData,
  generateConsolidatedGroupExcelReport,
  generateConsolidatedGroupPdfReport,
} from '../services/consolidatedReportService.js';

/** Emails a report file the user has just made to the office. */
export const emailReport = async (req, res) => {
  try {
    const sent = await emailReportFile({
      file: req.file,
      companyName: req.company?.name || req.companyId,
      sentBy: req.user?.name || req.user?.email,
    });
    return apiSuccess(res, sent, `${sent.filename} was sent to ${sent.sentTo}.`);
  } catch (error) {
    return apiError(res, error.message || 'The report could not be emailed.', error.status || 502, error);
  }
};

export const getDashboardStats = async (req, res) => {
  try {
    const { month } = req.query;
    const selectedMonth = month || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;

    const [year, mNum] = selectedMonth.split('-').map(Number);
    const startOfMonth = new Date(Date.UTC(year, mNum - 1, 1, 0, 0, 0, 0));
    const nextMonth = new Date(Date.UTC(year, mNum, 1, 0, 0, 0, 0));

    // 6-month trend window (single batch instead of 18 per-month queries)
    const monthOffsets = [5, 4, 3, 2, 1, 0];
    const trendMonths = monthOffsets.map((offset) => {
      const d = new Date(Date.UTC(year, mNum - 1 - offset, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    });
    const sixMonthStart = new Date(Date.UTC(year, mNum - 1 - 5, 1, 0, 0, 0, 0));

    // Fetch all required dashboard data in parallel with minimal field projections
    const [
      properties,
      totalUnits,
      mortgages,
      accounts,
      rentSchedules,
      expenseTxns,
      incomeTxns,
      recentTransactionsRaw,
      mortgagePayments,
      trendTxns,
    ] = await Promise.all([
      Property.find({ companyId: req.companyId, isActive: true })
        .select('currentValuation purchasePrice contractualRent')
        .lean(),
      Unit.countDocuments({ companyId: req.companyId, isActive: { $ne: false } }),
      Mortgage.find({ companyId: req.companyId, status: 'ACTIVE' })
        .select('outstandingPrincipalBalance')
        .lean(),
      Account.find({ companyId: req.companyId, isActive: true })
        .select('currentBalance')
        .lean(),
      RentSchedule.find({ companyId: req.companyId, billingMonth: selectedMonth })
        .lean()
        .then(withRentReceived),
      Transaction.find({
        companyId: req.companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
        transactionType: 'EXPENSE',
        transactionDate: { $gte: startOfMonth, $lt: nextMonth },
      })
        .select('amount')
        .lean(),
      Transaction.find({
        companyId: req.companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
        transactionType: 'INCOME',
        transactionDate: { $gte: startOfMonth, $lt: nextMonth },
      })
        .select('amount')
        .lean(),
      Transaction.find({
        companyId: req.companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
      })
        .sort({ transactionDate: -1, createdAt: -1 })
        .limit(6)
        .select('transactionDate voucherNo narration amount direction transactionType accountId categoryId propertyId')
        .populate('accountId', 'name bankName accountType')
        .populate('categoryId', 'name type')
        .populate('propertyId', 'name postcode')
        .lean(),
      MortgagePayment.find({
        companyId: req.companyId,
        status: { $ne: 'VOID' },
        isDeleted: { $ne: true },
        paymentDate: { $gte: startOfMonth, $lt: nextMonth },
      })
        .select('interestAmount principalAmount totalAmountPaid')
        .lean(),
      Transaction.find({
        companyId: req.companyId,
        status: 'POSTED',
        isDeleted: { $ne: true },
        transactionType: { $in: ['EXPENSE', 'INCOME'] },
        transactionDate: { $gte: sixMonthStart, $lt: nextMonth },
      })
        .select('transactionDate transactionType amount')
        .lean(),
    ]);

    const totalPortfolioValue = properties.reduce(
      (sum, p) => sum + (p.currentValuation || p.purchasePrice || 0),
      0
    );
    const totalMortgageDebt = mortgages.reduce(
      (sum, m) => sum + (m.outstandingPrincipalBalance || 0),
      0
    );
    const netEquity = Math.max(0, totalPortfolioValue - totalMortgageDebt);
    const averageLtv = totalPortfolioValue > 0 ? Math.round((totalMortgageDebt / totalPortfolioValue) * 100) : 0;
    const totalLiquidity = accounts.reduce((sum, a) => sum + (a.currentBalance || 0), 0);

    // 2. Monthly Rent Billings & Collections for active company
    const scheduledRent = rentSchedules.reduce((sum, s) => sum + (s.expectedAmount || 0), 0);
    const contractualMonthlyRent = properties.reduce((sum, p) => sum + (p.contractualRent || 0), 0);
    const expectedRent = scheduledRent > 0 ? scheduledRent : contractualMonthlyRent;
    const rentCollected = rentSchedules.reduce((sum, s) => sum + (s.paidAmount || 0), 0);
    const rentOutstanding = scheduledRent > 0
      ? rentSchedules.reduce((sum, s) => sum + (s.outstandingAmount || 0), 0)
      : Math.max(0, expectedRent - rentCollected);
    const collectionRate = expectedRent > 0 ? Math.round((rentCollected / expectedRent) * 100) : 0;

    // 3. Operating Expenses & money received in selected month
    const operatingExpenses = expenseTxns.reduce((sum, tx) => sum + (tx.amount || 0), 0);
    const moneyReceived = incomeTxns.reduce((sum, tx) => sum + (tx.amount || 0), 0);

    // 4. Mortgage Payments in selected month
    const mortgageInterestPaid = mortgagePayments.reduce((sum, p) => sum + (p.interestAmount || 0), 0);
    const mortgagePrincipalPaid = mortgagePayments.reduce((sum, p) => sum + (p.principalAmount || 0), 0);
    const totalMortgagePaid = mortgagePayments.reduce((sum, p) => sum + (p.totalAmountPaid || 0), 0);

    // 5. Net Cash Flow: only real ledger entries, so rent is never counted from both its bill and the bank
    const netCashFlow = round2(moneyReceived - operatingExpenses - totalMortgagePaid);

    // 6. Recent Transactions formatting
    const recentTransactions = recentTransactionsRaw.map((tx) => ({
      _id: tx._id,
      date: tx.transactionDate,
      voucherNo: tx.voucherNo,
      narration: tx.narration,
      amount: round2(tx.amount),
      direction: tx.direction,
      transactionType: tx.transactionType,
      categoryName: tx.categoryId?.name || tx.transactionType,
      propertyName: tx.propertyId?.name || '-',
      accountName: tx.accountId?.name || '-',
    }));

    // 7. Monthly Trends (Past 6 Months aggregated in memory from single-range queries)
    const trendBuckets = new Map(trendMonths.map((mStr) => [mStr, { income: 0, expTotal: 0 }]));
    for (const tx of trendTxns) {
      if (!tx.transactionDate) continue;
      const d = new Date(tx.transactionDate);
      const mStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const bucket = trendBuckets.get(mStr);
      if (!bucket) continue;
      if (tx.transactionType === 'EXPENSE') {
        bucket.expTotal += tx.amount || 0;
      } else if (tx.transactionType === 'INCOME') {
        bucket.income += tx.amount || 0;
      }
    }

    const monthlyTrends = trendMonths.map((mStr) => {
      const bucket = trendBuckets.get(mStr);
      const totalInc = round2(bucket.income);
      return {
        month: mStr,
        income: totalInc,
        expenses: round2(bucket.expTotal),
        net: round2(totalInc - bucket.expTotal),
      };
    });

    return apiSuccess(res, {
      companyId: req.companyId,
      month: selectedMonth,
      portfolio: {
        totalProperties: properties.length,
        totalUnits,
        contractualMonthlyRent: round2(contractualMonthlyRent),
        totalPortfolioValue: round2(totalPortfolioValue),
        totalMortgageDebt: round2(totalMortgageDebt),
        netEquity: round2(netEquity),
        averageLtv,
        totalLiquidity: round2(totalLiquidity),
      },
      monthly: {
        expectedRent: round2(expectedRent),
        rentCollected: round2(rentCollected),
        rentOutstanding: round2(rentOutstanding),
        collectionRate,
        operatingExpenses: round2(operatingExpenses),
        mortgageInterestPaid: round2(mortgageInterestPaid),
        mortgagePrincipalPaid: round2(mortgagePrincipalPaid),
        totalMortgagePaid: round2(totalMortgagePaid),
        netCashFlow,
      },
      recentTransactions,
      monthlyTrends,
    });
  } catch (error) {
    return apiError(res, 'Failed to fetch dashboard stats', 500, error);
  }
};

export const getPropertyProfitability = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const properties = await Property.find({ companyId: req.companyId, isActive: true }).lean();

    const dateFilter = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) {
      // Include every transaction on the end date itself, not just those at midnight.
      const inclusiveEnd = new Date(endDate);
      inclusiveEnd.setUTCHours(23, 59, 59, 999);
      dateFilter.$lte = inclusiveEnd;
    }

    const txQuery = { companyId: req.companyId, status: 'POSTED', isDeleted: { $ne: true } };
    if (startDate || endDate) txQuery.transactionDate = dateFilter;

    const [txns, mortgages] = await Promise.all([
      Transaction.find(txQuery).populate('categoryId', 'type name isRentalHead').lean(),
      Mortgage.find({ companyId: req.companyId, status: 'ACTIVE' }).lean(),
    ]);

    const report = properties.map((prop) => {
      const propIdStr = prop._id.toString();
      const propTxns = txns.filter((t) => t.propertyId?.toString() === propIdStr);
      const propMortgages = mortgages.filter((m) => m.propertyId?.toString() === propIdStr);

      // Same rules as Profit & loss, so loans and purchases are never shown as rent or running costs.
      let rentalIncome = 0;
      let operatingExpenses = 0;
      let mortgagePayments = 0;
      for (const t of propTxns) {
        if (t.transactionType === 'MORTGAGE_PAYMENT') {
          mortgagePayments += t.amount;
          continue;
        }
        const { classification } = classifyTransaction(t);
        if (classification === 'INCOME') rentalIncome += t.amount;
        else if (classification === 'OPERATING_EXPENSE') operatingExpenses += t.amount;
        else if (classification === 'FINANCE_COST') mortgagePayments += t.amount;
      }

      const netOperatingIncome = round2(rentalIncome - operatingExpenses);
      const netCashFlow = round2(rentalIncome - operatingExpenses - mortgagePayments);
      const valuation = prop.currentValuation || prop.purchasePrice || 0;
      const totalDebt = propMortgages.reduce((sum, m) => sum + (m.outstandingPrincipalBalance || 0), 0);
      // Gross yield = annual contractual rent / valuation. It must not depend on the
      // selected date range: multiplying all-time receipts by 12 overstated it badly.
      const annualContractualRent = (prop.contractualRent || 0) * 12;

      return {
        propertyId: prop._id,
        name: prop.name,
        postcode: prop.postcode,
        valuation: round2(valuation),
        totalMortgageDebt: round2(totalDebt),
        rentalIncome: round2(rentalIncome),
        operatingExpenses: round2(operatingExpenses),
        netOperatingIncome,
        mortgagePayments: round2(mortgagePayments),
        netCashFlow,
        grossYield: valuation > 0 ? round2((annualContractualRent / valuation) * 100) : 0,
      };
    });

    return apiSuccess(res, { properties: report, count: report.length });
  } catch (error) {
    return apiError(res, 'Failed to generate property profitability report', 500, error);
  }
};

export const getFinancialYearReport = async (req, res) => {
  try {
    const { taxYear = '2026-2027' } = req.query;
    if (!/^\d{4}-\d{4}$/.test(String(taxYear))) {
      return apiError(res, 'Tax year must look like 2026-2027.', 400);
    }
    // Standard UK Tax Year runs from 6 April to 5 April
    const [startYear] = String(taxYear).split('-').map(Number);
    const startDate = new Date(Date.UTC(startYear, 3, 6)); // 6 April
    const endDate = new Date(Date.UTC(startYear + 1, 3, 5, 23, 59, 59)); // 5 April

    // Built from the same engine as Profit & loss, so the two reports always agree.
    const [pnl, disallowedCategories] = await Promise.all([
      calculateProfitAndLoss({
        companyId: req.companyId,
        datePreset: 'UK_TAX_YEAR',
        taxYear,
        includeComparison: false,
      }),
      Category.find({ companyId: req.companyId, isAllowableTaxDeduction: false }).select('_id').lean(),
    ]);
    const disallowedIds = disallowedCategories.map((c) => c._id);
    const expenseIds = pnl.breakdown.operatingExpenses.flatMap((c) =>
      c.transactions.filter((t) => t.transactionType !== 'MORTGAGE_PAYMENT').map((t) => t._id)
    );
    const disallowed = disallowedIds.length
      ? await Transaction.find({
          companyId: req.companyId,
          _id: { $in: expenseIds },
          categoryId: { $in: disallowedIds },
        })
          .select('amount')
          .lean()
      : [];

    const grossRentalIncome = pnl.summary.totalIncome;
    // Includes lender fees, which Profit & loss also counts as an operating cost.
    const allowableExpenses = round2(
      pnl.summary.operatingExpenses - disallowed.reduce((sum, t) => sum + (t.amount || 0), 0)
    );
    const mortgageInterestFinanceCosts = pnl.summary.financeCosts;
    const mortgagePrincipalRepaid =
      pnl.breakdown.excluded.find((e) => e.classification === 'EXCLUDED_PRINCIPAL')?.total || 0;

    const netTaxableProfitBeforeFinanceCosts = round2(grossRentalIncome - allowableExpenses);

    // Section 24 HMRC statutory basic-rate (20%) tax reducer
    const qualifyingFinanceCosts = Math.min(
      mortgageInterestFinanceCosts,
      Math.max(0, netTaxableProfitBeforeFinanceCosts)
    );
    const section24TaxCreditEstimated = round2(qualifyingFinanceCosts * 0.20);
    const carriedForwardFinanceCosts = round2(
      Math.max(0, mortgageInterestFinanceCosts - qualifyingFinanceCosts)
    );

    return apiSuccess(res, {
      taxYear,
      period: { startDate, endDate },
      grossRentalIncome: round2(grossRentalIncome),
      allowableExpenses: round2(allowableExpenses),
      netTaxableProfitBeforeFinanceCosts,
      mortgageInterestFinanceCosts: round2(mortgageInterestFinanceCosts),
      mortgagePrincipalRepaid: round2(mortgagePrincipalRepaid),
      qualifyingFinanceCosts: round2(qualifyingFinanceCosts),
      section24TaxCreditEstimated,
      carriedForwardFinanceCosts,
      notes: {
        disclaimer: 'Estimated statutory Section 24 tax reducer (20% relief) under HMRC rules. Basic-rate relief is capped by property business profits. Final tax liability requires professional verification by a UK Chartered Accountant (ICAEW/CTA).',
      },
    });
  } catch (error) {
    return apiError(res, 'Failed to generate UK tax year report', 500, error);
  }
};

/**
 * Interactive preview of ledger report with KPIs and first slice of data
 */
export const getLedgerReportPreview = async (req, res) => {
  try {
    const filters = { ...req.query, ...req.body, companyId: req.companyId };
    const reportData = await buildLedgerReportData(filters);

    const previewLimit = Math.min(Number(req.query.limit) || 100, 500);
    const previewRows = reportData.entries.slice(0, previewLimit);

    return apiSuccess(res, {
      reportRef: reportData.reportRef,
      reportTitle: reportData.reportTitle,
      companyId: reportData.companyId,
      companyName: reportData.companyName,
      scope: reportData.scope,
      scopeDescription: reportData.scopeDescription,
      periodLabel: reportData.periodLabel,
      datePreset: reportData.datePreset,
      periodStart: reportData.periodStart,
      periodEnd: reportData.periodEnd,
      isLiquidity: reportData.isLiquidity,
      isMortgage: reportData.isMortgage,
      summary: reportData.summary,
      categoryBreakdown: reportData.categoryBreakdown,
      propertyBreakdown: reportData.propertyBreakdown,
      totalCount: reportData.entries.length,
      previewRows,
      hasMore: reportData.entries.length > previewLimit,
    });
  } catch (error) {
    console.error('Error generating ledger report preview:', error);
    return apiError(res, error.status ? error.message : 'Failed to generate ledger report preview', error.status || 500, error);
  }
};

/**
 * Generate and stream formatted Excel (.xlsx) file
 */
export const exportLedgerExcel = async (req, res) => {
  try {
    const filters = { ...req.query, ...req.body, companyId: req.companyId };
    const reportData = await buildLedgerReportData(filters);
    const buffer = await generateExcelReport(reportData);

    const safeScope = (reportData.scope || 'COMPLETE').toLowerCase();
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `Pixx_UK_Ledger_${req.companyId || 'company'}_${safeScope}_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`
    );
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    console.error('Error exporting Excel ledger report:', error);
    return apiError(res, error.status ? error.message : 'Failed to export Excel ledger report', error.status || 500, error);
  }
};

/**
 * Generate and stream vector corporate PDF report
 */
export const exportLedgerPdf = async (req, res) => {
  try {
    const filters = { ...req.query, ...req.body, companyId: req.companyId };
    const reportData = await buildLedgerReportData(filters);
    const buffer = await generatePdfReport(reportData);

    const safeScope = (reportData.scope || 'COMPLETE').toLowerCase();
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `Pixx_UK_Ledger_${req.companyId || 'company'}_${safeScope}_${dateStr}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`
    );
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    console.error('Error exporting PDF ledger report:', error);
    return apiError(res, error.status ? error.message : 'Failed to export PDF ledger report', error.status || 500, error);
  }
};

/**
 * Generate and stream Landlord Rent Statement Excel (.xlsx) file
 * Exact 2-sheet structure: Rent Income Report & Portfolio Summary (Direct Properties, No Inside Units)
 */
export const exportLandlordRentStatementExcel = async (req, res) => {
  try {
    // Optional ?month=YYYY-MM picks the statement's last month; default is the current UK month.
    const buffer = await generateLandlordRentStatementExcel(req.companyId, { endMonth: req.query.month });
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `Landlord_Report_${req.companyId || 'company'}_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`
    );
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    return apiError(res, 'Failed to export Landlord Rent Statement Excel report', 500, error);
  }
};

/**
 * GET /api/reports/monthly, /monthly/excel and /monthly/pdf?from=YYYY-MM&to=YYYY-MM
 * The files also take hide=key,key: summary columns to leave out.
 * The owner's monthly reports: summary, profit and loss, balance sheet, rent and interest.
 */
const monthlyReportHandler = (send) => async (req, res) => {
  try {
    const report = await buildMonthlyReport(req.companyId, { from: req.query.from, to: req.query.to });
    return await send(res, report);
  } catch (error) {
    if (error.statusCode === 400) return apiError(res, error.message, 400);
    return apiError(res, 'Failed to build the monthly reports', 500, error);
  }
};
const sendMonthlyFile = (render, contentType, extension) => monthlyReportHandler(async (res, report) => {
  const buffer = await render(hideColumns(report, String(res.req.query.hide || '').split(',')));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${report.companyId}_Monthly_Reports_${report.from}${report.to === report.from ? '' : `_to_${report.to}`}.${extension}"`);
  res.setHeader('Content-Length', buffer.length);
  return res.end(buffer);
});
export const getMonthlyReport = monthlyReportHandler((res, report) => apiSuccess(res, report, 'Monthly reports ready'));
export const exportMonthlyReportExcel = sendMonthlyFile(monthlyReportExcel, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx');
export const exportMonthlyReportPdf = sendMonthlyFile(monthlyReportPdf, 'application/pdf', 'pdf');

/** GET /api/reports/expense-ledgers, /expense-ledgers/excel and /expense-ledgers/pdf?from=YYYY-MM-DD&to=YYYY-MM-DD */
const expenseLedgerHandler = (send) => async (req, res) => {
  try {
    return await send(res, await buildExpenseLedgers(req.companyId, { from: req.query.from, to: req.query.to }));
  } catch (error) {
    if (error.statusCode === 400) return apiError(res, error.message, 400);
    return apiError(res, 'Failed to build the expense ledgers', 500, error);
  }
};
const sendExpenseFile = (render, contentType, extension) => expenseLedgerHandler(async (res, report) => {
  const buffer = await render(report);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${report.companyId}_Expense_Ledgers_${report.from}_to_${report.to}.${extension}"`);
  res.setHeader('Content-Length', buffer.length);
  return res.end(buffer);
});
export const getExpenseLedgers = expenseLedgerHandler((res, report) => apiSuccess(res, report, 'Expense ledgers ready'));
export const exportExpenseLedgersExcel = sendExpenseFile(expenseLedgersExcel, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx');
export const exportExpenseLedgersPdf = sendExpenseFile(expenseLedgersPdf, 'application/pdf', 'pdf');

/**
 * Companies the signed-in user may see in group reports.
 * Users with no allowedCompanies list keep full access (unchanged behaviour).
 */
const allowedCompanyIdsFor = (user) => {
  if (!Array.isArray(user?.allowedCompanies) || user.allowedCompanies.length === 0) return null;
  return user.allowedCompanies.map((c) => normalizeCompanyId(c)).filter(Boolean);
};

/**
 * Master Group Portfolio Overview (All 6 Companies)
 */
export const getConsolidatedOverview = async (req, res) => {
  try {
    const data = await getConsolidatedGroupOverviewData({ companyIds: allowedCompanyIdsFor(req.user) });
    return apiSuccess(res, data, 'Consolidated group portfolio overview retrieved successfully');
  } catch (error) {
    return apiError(res, 'Failed to fetch consolidated overview', 500, error);
  }
};

/**
 * Export Consolidated All-Companies Excel Report (.xlsx)
 * Modeled on "Rent Deails for Software (1).xlsx"
 */
export const exportConsolidatedExcel = async (req, res) => {
  try {
    const buffer = await generateConsolidatedGroupExcelReport({
      companyIds: allowedCompanyIdsFor(req.user),
      endMonth: req.query.month,
    });
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `Consolidated_Rent_Details_All_Companies_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`
    );
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    return apiError(res, 'Failed to export consolidated Excel report', 500, error);
  }
};

/**
 * Export Attractive, Beautiful Corporate PDF Report for All 6 Companies
 */
export const exportConsolidatedPdf = async (req, res) => {
  try {
    const requestedCompany = req.query.companyId || req.headers['x-company-id'];
    const company = requestedCompany && requestedCompany !== 'all' ? getCompanyById(requestedCompany) : null;
    if (requestedCompany && requestedCompany !== 'all' && !company) {
      return apiError(res, 'Select a valid company for the portfolio report.', 400);
    }
    const companyId = company?.id;
    const allowedIds = allowedCompanyIdsFor(req.user);
    if (companyId && allowedIds && !allowedIds.includes(companyId)) {
      return apiError(res, 'You do not have access to this company.', 403);
    }
    const buffer = await generateConsolidatedGroupPdfReport({ companyId, companyIds: allowedIds });
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = companyId
      ? `${companyId.toUpperCase()}_Single_Company_Report_${dateStr}.pdf`
      : `Consolidated_Group_Portfolio_Report_${dateStr}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`
    );
    res.setHeader('Content-Length', buffer.length);
    return res.end(buffer);
  } catch (error) {
    return apiError(res, 'Failed to export consolidated PDF report', 500, error);
  }
};


