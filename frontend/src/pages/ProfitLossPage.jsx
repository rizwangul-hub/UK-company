import React, { useState, useEffect, useMemo } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Landmark,
  Receipt,
  Calendar,
  Percent,
  ArrowUpRight,
  ArrowDownRight,
  ArrowDownLeft,
  RefreshCw,
  Download,
  Printer,
  FileSpreadsheet,
  FileText,
  Layers,
  Eye,
  X,
  Search,
  ChevronRight,
  ChevronDown,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Filter,
  ExternalLink,
  BookOpen,
  PieChart,
  HelpCircle,
  Clock,
} from 'lucide-react';
import { pnlAPI, propertiesAPI, getApiCache } from '../services/api.js';
import EmailReportButton from '../components/EmailReportButton.jsx';
import { formatGBP, formatUKDate } from '../utils/formatters.js';
import SingleVoucherPrintModal from '../components/SingleVoucherPrintModal.jsx';
import pixxLogo from '../assets/logo.png';
import { ModalPortal } from '../components/ModalPortal.jsx';

/** viewTab: 'STATEMENT' | 'PROPERTIES' | 'TRENDS' | 'EXCLUSIONS', chosen in the ledger menu. onReport gets the report on screen. */
export function ProfitLossPage({ selectedCompany, viewTab = 'STATEMENT', onReport }) {
  const companySlug = selectedCompany?.slug || selectedCompany?.id || 'old-street';
  const cachedReport = getApiCache('/pnl', { params: { datePreset: 'THIS_YEAR' } });

  const now = new Date();
  const currentYear = now.getFullYear();
  const activeFinancialStartYear = now.getMonth() === 0 ? currentYear - 1 : currentYear;
  const activeFinancialYear = `${activeFinancialStartYear}-${activeFinancialStartYear + 1}`;
  const activeUkTaxStartYear =
    now.getMonth() < 3 || (now.getMonth() === 3 && now.getDate() < 6) ? currentYear - 1 : currentYear;
  const activeUkTaxYear = `${activeUkTaxStartYear}-${activeUkTaxStartYear + 1}`;

  // Filter States
  const [datePreset, setDatePreset] = useState('THIS_YEAR');
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [taxYear, setTaxYear] = useState(activeUkTaxYear);
  const [financialYear, setFinancialYear] = useState(activeFinancialYear);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Data States
  const [reportData, setReportData] = useState(cachedReport?.data || null);
  const [loading, setLoading] = useState(!cachedReport?.data);
  const [errorMsg, setErrorMsg] = useState('');
  const [propertiesList, setPropertiesList] = useState([]);

  useEffect(() => {
    onReport?.(reportData);
  }, [reportData, onReport]);

  // Drilldown Modal / State
  const [activeDrilldown, setActiveDrilldown] = useState(null); // { title, type, transactions, total }
  const [drilldownSearch, setDrilldownSearch] = useState('');
  const [statementSearch, setStatementSearch] = useState('');
  const [activeVoucher, setActiveVoucher] = useState(null);
  const [reviewingTx, setReviewingTx] = useState(null);
  const [reclassifying, setReclassifying] = useState(false);

  // Load Properties for dropdown
  useEffect(() => {
    const loadProperties = async () => {
      try {
        const res = await propertiesAPI.getAll();
        if (res?.success && res.data?.properties) {
          setPropertiesList(res.data.properties);
        }
      } catch (err) {
        console.error('Failed to load properties for P&L filter:', err);
      }
    };
    loadProperties();
  }, [selectedCompany]);

  // Fetch P&L Report
  const fetchPnL = async (force = false) => {
    try {
      setLoading(true);
      setErrorMsg('');

      const params = exportParams();

      const res = await pnlAPI.getReport(params, { forceRefresh: force });
      if (res?.success && res.data) {
        setReportData(res.data);
      } else {
        setReportData(null);
        setErrorMsg(res?.message || 'Failed to generate Profit and Loss statement');
      }
    } catch (err) {
      console.error('Failed to fetch P&L report:', err);
      setErrorMsg(err.response?.data?.message || err.message || 'Error loading Profit and Loss data');
      setReportData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPnL();
  }, [datePreset, selectedPropertyId, taxYear, financialYear, selectedCompany]);

  const handleCustomDateSubmit = (e) => {
    e.preventDefault();
    fetchPnL(true);
  };

  // Direct Exports
  const exportParams = () => ({
    propertyId: selectedPropertyId || undefined,
    datePreset,
    startDate: datePreset === 'CUSTOM' ? startDate : undefined,
    endDate: datePreset === 'CUSTOM' ? endDate : undefined,
    taxYear:
      datePreset === 'UK_TAX_YEAR'
        ? taxYear
        : datePreset === 'FINANCIAL_YEAR'
          ? financialYear
          : undefined,
  });
  const handleExportExcel = async () => {
    try {
      await pnlAPI.downloadExcel(exportParams());
    } catch (err) {
      alert(err.message || 'Excel export failed');
    }
  };

  const handleExportPdf = async () => {
    try {
      await pnlAPI.downloadPdf(exportParams());
    } catch (err) {
      alert(err.message || 'PDF export failed');
    }
  };

  const handleExportCsv = async () => {
    try {
      await pnlAPI.downloadCsv(exportParams());
    } catch (err) {
      alert(err.message || 'CSV export failed');
    }
  };

  // Reclassify Transaction
  const handleReclassify = async (txId, newClassification) => {
    try {
      setReclassifying(true);
      const res = await pnlAPI.classifyTransaction(txId, {
        classification: newClassification,
        reason: `Reclassified from P&L review screen by operator`,
      });
      if (res?.success) {
        setReviewingTx(null);
        fetchPnL(true);
      } else {
        alert(res?.message || 'Classification update failed');
      }
    } catch (err) {
      alert(err.message || 'Failed to reclassify transaction');
    } finally {
      setReclassifying(false);
    }
  };

  const summary = reportData?.summary || {
    totalIncome: 0,
    operatingExpenses: 0,
    financeCosts: 0,
    totalExpenses: 0,
    netResult: 0,
    netProfit: 0,
    netLoss: 0,
    isProfit: true,
    netProfitMargin: 0,
    totalTransactions: 0,
    unclassifiedCount: 0,
    unclassifiedTotal: 0,
    totalExcluded: 0,
  };

  const comparison = reportData?.comparison;

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl dashboard-header-banner">
        <div className="flex items-center gap-3.5">
          <div className="h-12 w-12 rounded-xl bg-slate-900/90 border border-slate-700/60 flex items-center justify-center p-1.5 shadow-md shrink-0">
            <img src={pixxLogo} alt="Pixx Technologies Logo" className="h-full w-full object-contain" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                {selectedCompany?.name ? `${selectedCompany.name} Profit & Loss (P&L)` : 'UK Property Profit & Loss'}
              </h1>
              {selectedCompany?.legalName && (
                <span className="px-2.5 py-0.5 rounded text-xs font-black uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  {selectedCompany.legalName}
                </span>
              )}
              <span className="px-2 py-0.5 rounded text-xs font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                Official P&amp;L Module
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-medium mt-0.5 max-w-3xl">
              Audited operational profitability calculated automatically from posted transactions, rent collections, and mortgage interest.
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleExportExcel}
            disabled={!reportData || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs shadow-sm shadow-emerald-600/20 transition cursor-pointer"
            title="Download multi-sheet formatted Excel workbook"
          >
            <FileSpreadsheet size={15} />
            <span>Excel (.xlsx)</span>
          </button>

          <button
            onClick={handleExportPdf}
            disabled={!reportData || loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            title="Download the statement as a PDF"
          >
            <Download size={13} />
            <span>PDF</span>
          </button>

          <button
            onClick={handleExportCsv}
            disabled={!reportData || loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-40 font-bold text-xs shadow-sm transition cursor-pointer"
            title="Export CSV data"
          >
            <Download size={13} />
            <span>CSV</span>
          </button>

          <button
            onClick={() => window.print()}
            disabled={!reportData || loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-40 font-bold text-xs shadow-sm transition cursor-pointer"
          >
            <Printer size={13} />
            <span>Print</span>
          </button>

          <div className="text-xs">
            <EmailReportButton
              disabled={!reportData || loading}
              formats={[
                ['PDF', () => pnlAPI.downloadPdf(exportParams())],
                ['Excel', () => pnlAPI.downloadExcel(exportParams())],
                ['CSV', () => pnlAPI.downloadCsv(exportParams())],
              ]}
            />
          </div>

          <button
            onClick={() => fetchPnL(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-sm transition cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Filter & Period Selector Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          {/* Property Filter */}
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Property Filter
            </label>
            <select
              value={selectedPropertyId}
              onChange={(e) => setSelectedPropertyId(e.target.value)}
              className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">★ Entire Portfolio (All Properties &amp; Company Heads)</option>
              {propertiesList.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.title || p.name || p.addressLine1} {p.postcode ? `(${p.postcode})` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Date Range Preset */}
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Financial Reporting Period
            </label>
            <select
              value={datePreset}
              onChange={(e) => setDatePreset(e.target.value)}
              className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="THIS_YEAR">This Year (Calendar {currentYear})</option>
              <option value="FINANCIAL_YEAR">Financial Year (1 Feb – 31 Jan)</option>
              <option value="THIS_MONTH">This Month</option>
              <option value="LAST_MONTH">Last Month</option>
              <option value="THIS_QUARTER">This Quarter</option>
              <option value="LAST_YEAR">Last Year ({currentYear - 1})</option>
              <option value="UK_TAX_YEAR">UK Tax Year (6 Apr – 5 Apr)</option>
              <option value="CUSTOM">Custom Date Range</option>
              <option value="ALL">All Time (Full Ledger History)</option>
            </select>
          </div>

          {/* Financial Year, Tax Year or Custom Date */}
          {datePreset === 'FINANCIAL_YEAR' ? (
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Select Financial Year (1 Feb – 31 Jan)
              </label>
              <select
                value={financialYear}
                onChange={(e) => setFinancialYear(e.target.value)}
                className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {[0, 1, 2].map((offset) => {
                  const y = activeFinancialStartYear - offset;
                  const val = `${y}-${y + 1}`;
                  const tag = offset === 0 ? 'Current Financial Year' : offset === 1 ? 'Previous Financial Year' : 'Historical Financial Year';
                  return (
                    <option key={val} value={val}>
                      {y} / {y + 1} (1 Feb {y} – 31 Jan {y + 1}) · {tag}
                    </option>
                  );
                })}
              </select>
            </div>
          ) : datePreset === 'UK_TAX_YEAR' ? (
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Select UK Tax Year
              </label>
              <select
                value={taxYear}
                onChange={(e) => setTaxYear(e.target.value)}
                className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {[0, 1, 2].map((offset) => {
                  const y = activeUkTaxStartYear - offset;
                  const val = `${y}-${y + 1}`;
                  const tag = offset === 0 ? 'Current UK Tax Year' : offset === 1 ? 'Previous UK Tax Year' : 'Historical Tax Year';
                  return (
                    <option key={val} value={val}>
                      {y} / {y + 1} ({tag})
                    </option>
                  );
                })}
              </select>
            </div>
          ) : datePreset === 'CUSTOM' ? (
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">Start Date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 font-medium text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex-1">
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 font-medium text-slate-900 dark:text-white"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Active Period Scope
              </label>
              <div className="py-2.5 px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 font-bold text-slate-700 dark:text-slate-300 truncate">
                {reportData?.periodLabel || 'All Recorded Dates'}
              </div>
            </div>
          )}

          <div>
            <span className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">Accounting Basis</span>
            <div className="py-2.5 px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 font-bold text-slate-700 dark:text-slate-300">
              Cash (money received and paid)
            </div>
          </div>
        </div>

        {datePreset === 'CUSTOM' && (
          <div className="flex justify-end pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              onClick={handleCustomDateSubmit}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              Apply Custom Range
            </button>
          </div>
        )}
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200 text-xs font-bold flex items-center gap-2">
          <X size={16} className="text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Unclassified / Needs Review Alert Banner */}
      {summary.unclassifiedCount > 0 && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-300 dark:border-amber-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-amber-900 dark:text-amber-200 font-bold">
            <AlertTriangle size={18} className="text-amber-600 shrink-0" />
            <div>
              <span className="font-black">{summary.unclassifiedCount} Unclassified / Ambiguous Transactions ({formatGBP(summary.unclassifiedTotal)})</span>
              <p className="text-xs text-amber-800 dark:text-amber-300/80 font-medium">
                These transactions lack a clear nominal head and are excluded from profit calculations until classified.
              </p>
            </div>
          </div>
          <button
            onClick={() => setActiveDrilldown({
              title: 'Unclassified Transactions Needing Review',
              type: 'UNCLASSIFIED',
              transactions: reportData.unclassifiedList,
              total: summary.unclassifiedTotal,
            })}
            className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black shadow-sm transition cursor-pointer shrink-0"
          >
            Review &amp; Classify ({summary.unclassifiedCount})
          </button>
        </div>
      )}

      {/* Top 5 Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        {/* 1. Total Operating Revenue */}
        <div
          onClick={() => {
            const allIncomeTxs = reportData?.breakdown?.income?.flatMap((c) => c.transactions || []) || [];
            if (allIncomeTxs.length > 0) {
              setActiveDrilldown({
                title: 'All Operating Revenue & Rental Receipts',
                type: 'INCOME',
                transactions: allIncomeTxs,
                total: summary.totalIncome,
              });
            }
          }}
          className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden cursor-pointer hover:border-emerald-500/50 hover:shadow-md transition group"
          title="Click to view all revenue vouchers in popup"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-black uppercase tracking-wider group-hover:text-emerald-500 transition">Total Revenue</span>
            <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 group-hover:bg-emerald-500/20 transition">
              <ArrowDownLeft size={16} />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 tracking-tight tabular-nums">
            {formatGBP(summary.totalIncome)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1 font-semibold">
            {comparison ? (
              <span className={comparison.incomeDelta >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                {comparison.incomeDelta >= 0 ? '+' : ''}{comparison.incomeDeltaPct}% vs prev
              </span>
            ) : (
              <span>Operating Inflows</span>
            )}
          </div>
        </div>

        {/* 2. Total Operating Expenses */}
        <div
          onClick={() => {
            const allExpTxs = reportData?.breakdown?.operatingExpenses?.flatMap((c) => c.transactions || []) || [];
            if (allExpTxs.length > 0) {
              setActiveDrilldown({
                title: 'All Operating Overheads & Property Expenses',
                type: 'OPERATING_EXPENSE',
                transactions: allExpTxs,
                total: summary.operatingExpenses,
              });
            }
          }}
          className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden cursor-pointer hover:border-rose-500/50 hover:shadow-md transition group"
          title="Click to view all operating expense vouchers in popup"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-black uppercase tracking-wider group-hover:text-rose-500 transition">Operating Expenses</span>
            <div className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 group-hover:bg-rose-500/20 transition">
              <ArrowUpRight size={16} />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl font-extrabold text-rose-600 dark:text-rose-400 tracking-tight tabular-nums">
            {formatGBP(summary.operatingExpenses)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-semibold">
            Repairs &amp; overheads
          </div>
        </div>

        {/* 3. Finance Costs (Mortgage Interest) */}
        <div
          onClick={() => {
            const allFinTxs = reportData?.breakdown?.financeCosts?.flatMap((c) => c.transactions || []) || [];
            if (allFinTxs.length > 0) {
              setActiveDrilldown({
                title: 'All Mortgage & Loan Interest Expenditure',
                type: 'FINANCE_COST',
                transactions: allFinTxs,
                total: summary.financeCosts,
              });
            }
          }}
          className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden cursor-pointer hover:border-indigo-500/50 hover:shadow-md transition group"
          title="Click to view all finance cost vouchers in popup"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-black uppercase tracking-wider group-hover:text-indigo-400 transition">Finance Costs</span>
            <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400 group-hover:bg-indigo-500/20 transition">
              <Landmark size={16} />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl font-extrabold text-indigo-600 dark:text-indigo-400 tracking-tight tabular-nums">
            {formatGBP(summary.financeCosts)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-semibold">
            Mortgage &amp; loan interest
          </div>
        </div>

        {/* 4. Net Profit / Net Loss */}
        <div className={`executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden border-2 ${
          summary.isProfit ? 'border-emerald-500/40 bg-emerald-50/20' : 'border-rose-500/40 bg-rose-50/20'
        }`}>
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className={`text-xs font-black uppercase tracking-wider ${
              summary.isProfit ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
            }`}>
              {summary.isProfit ? 'Net Profit' : 'Net Loss'}
            </span>
            <div className={`p-1.5 rounded-lg ${
              summary.isProfit ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
            }`}>
              {summary.isProfit ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
            </div>
          </div>
          <div className={`font-display text-xl sm:text-2xl font-black tracking-tight tabular-nums ${
            summary.isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}>
            {summary.isProfit ? formatGBP(summary.netProfit) : `(${formatGBP(summary.netLoss)})`}
          </div>
          <div className="text-xs font-semibold mt-1 text-slate-500 dark:text-slate-400">
            {summary.corporationTax ? `After ${formatGBP(summary.corporationTax)} Corporation Tax` : summary.isProfit ? 'Profitable Performance' : 'Operational Deficit'}
          </div>
        </div>

        {/* 5. Profit Margin % */}
        <div className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-black uppercase tracking-wider">Net Profit Margin</span>
            <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400">
              <Percent size={16} />
            </div>
          </div>
          <div className={`font-display text-xl sm:text-2xl font-black tracking-tight tabular-nums ${
            summary.isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}>
            {Number(summary.netProfitMargin || 0).toFixed(2)}%
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-semibold">
            {summary.totalIncome > 0 ? 'Margin on revenue' : 'No revenue recorded'}
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* VIEW 1: STRUCTURED PROFIT & LOSS STATEMENT (AUDITED TABLE)            */}
      {/* ===================================================================== */}
      {viewTab === 'STATEMENT' && (() => {
        const stmtQ = statementSearch.trim().toLowerCase();
        const matchItem = (item) => !stmtQ || item.category.toLowerCase().includes(stmtQ) || (item.transactions || []).some((t) =>
          [t.voucherNo, t.narration, t.propertyName].some((v) => String(v || '').toLowerCase().includes(stmtQ))
        );
        return (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4 gap-3">
            <div>
              <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                Detailed Statement of Profit or Loss
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
                Every category total is clickable. Click any row to inspect underlying vouchers and transactions.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-full sm:w-64">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={statementSearch}
                  onChange={(e) => setStatementSearch(e.target.value)}
                  placeholder="Search head, sub-head, voucher..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-7 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {statementSearch && (
                  <button
                    type="button"
                    onClick={() => setStatementSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                    aria-label="Clear statement search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <div className="text-xs font-bold px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                Accounting Basis: <span className="text-indigo-600 dark:text-indigo-400 font-black">{reportData?.basisLabel}</span>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="py-20 text-center text-xs text-slate-500 font-bold flex items-center justify-center gap-2">
              <RefreshCw size={18} className="animate-spin text-indigo-600" />
              Calculating Profit &amp; Loss from master ledger...
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="report-table w-full text-left">
                <thead className="bg-slate-100/90 dark:bg-slate-800 text-slate-800 dark:text-slate-200 uppercase font-black border-b border-slate-200 dark:border-slate-700 tracking-wider">
                  <tr>
                    <th className="p-3.5">Nominal Category Head</th>
                    <th className="hidden sm:table-cell p-3.5 text-center w-24">Vouchers</th>
                    <th className="p-3.5 text-right w-44">Amount (£)</th>
                    <th className="hidden sm:table-cell p-3.5 text-center w-32">Drilldown</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-medium text-slate-900 dark:text-slate-100">
                  {/* 1. REVENUE (INCOME) SECTION */}
                  <tr className="bg-emerald-500/10 font-black text-emerald-950 dark:text-emerald-200 border-t border-b border-emerald-500/30">
                    <td colSpan={4} className="p-3">
                      <div className="flex items-center gap-2">
                        <ArrowDownLeft size={14} className="text-emerald-600" />
                        <span>1. Operating Revenue (Income)</span>
                      </div>
                    </td>
                  </tr>

                  {reportData?.breakdown?.income?.filter(matchItem).map((item) => (
                    <tr
                      key={item.category}
                      onClick={() => setActiveDrilldown({
                        title: `Revenue: ${item.category}`,
                        type: 'INCOME',
                        transactions: item.transactions,
                        total: item.total,
                      })}
                      className="hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 transition cursor-pointer group"
                      title="Click to view underlying transactions"
                    >
                      <td className="p-3 pl-6 font-medium text-slate-800 dark:text-slate-200">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400 group-hover:text-emerald-600">&bull;</span>
                          <span>{item.category}</span>
                        </div>
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center text-slate-500 tabular-nums">{item.count}</td>
                      <td className="p-3 text-right tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                        {formatGBP(item.total)}
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-300 group-hover:underline">
                          <span>Inspect</span>
                          <ChevronRight size={12} />
                        </span>
                      </td>
                    </tr>
                  ))}

                  <tr className="bg-emerald-50 dark:bg-emerald-950/40 font-black border-t-2 border-emerald-500/40 text-emerald-950 dark:text-emerald-200">
                    <td className="p-3 pl-6">Total Operating Revenue</td>
                    <td className="hidden sm:table-cell p-3 text-center tabular-nums">
                      {reportData?.breakdown?.income?.reduce((sum, c) => sum + c.count, 0) || 0}
                    </td>
                    <td className="p-3 text-right tabular-nums font-extrabold text-emerald-700 dark:text-emerald-300">
                      {formatGBP(summary.totalIncome)}
                    </td>
                    <td className="hidden sm:table-cell"></td>
                  </tr>

                  {/* 2. OPERATING EXPENSES SECTION */}
                  <tr className="bg-rose-500/10 font-black text-rose-950 dark:text-rose-200 border-t-2 border-b border-rose-500/30">
                    <td colSpan={4} className="p-3">
                      <div className="flex items-center gap-2">
                        <ArrowUpRight size={14} className="text-rose-600" />
                        <span>2. Operating Expenses (Admin &amp; Property Overheads)</span>
                      </div>
                    </td>
                  </tr>

                  {reportData?.breakdown?.operatingExpenses?.filter(matchItem).map((item) => (
                    <tr
                      key={item.category}
                      onClick={() => setActiveDrilldown({
                        title: `Expense: ${item.category}`,
                        type: 'OPERATING_EXPENSE',
                        transactions: item.transactions,
                        total: item.total,
                      })}
                      className="hover:bg-rose-50/50 dark:hover:bg-rose-950/20 transition cursor-pointer group"
                      title="Click to view underlying transactions"
                    >
                      <td className="p-3 pl-6 font-medium text-slate-800 dark:text-slate-200">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400 group-hover:text-rose-600">&bull;</span>
                          <span>{item.category}</span>
                        </div>
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center text-slate-500 tabular-nums">{item.count}</td>
                      <td className="p-3 text-right tabular-nums font-semibold text-rose-700 dark:text-rose-400">
                        {formatGBP(item.total)}
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-700 dark:text-rose-300 group-hover:underline">
                          <span>Inspect</span>
                          <ChevronRight size={12} />
                        </span>
                      </td>
                    </tr>
                  ))}

                  <tr className="bg-rose-50 dark:bg-rose-950/40 font-black border-t-2 border-rose-500/40 text-rose-950 dark:text-rose-200">
                    <td className="p-3 pl-6">Total Operating Expenses</td>
                    <td className="hidden sm:table-cell p-3 text-center tabular-nums">
                      {reportData?.breakdown?.operatingExpenses?.reduce((sum, c) => sum + c.count, 0) || 0}
                    </td>
                    <td className="p-3 text-right tabular-nums font-extrabold text-rose-700 dark:text-rose-300">
                      {formatGBP(summary.operatingExpenses)}
                    </td>
                    <td className="hidden sm:table-cell"></td>
                  </tr>

                  {/* 3. FINANCE COSTS (MORTGAGE INTEREST) */}
                  <tr className="bg-indigo-500/10 font-black text-indigo-950 dark:text-indigo-200 border-t-2 border-b border-indigo-500/30">
                    <td colSpan={4} className="p-3">
                      <div className="flex items-center gap-2">
                        <Landmark size={14} className="text-indigo-600" />
                        <span>3. Finance Costs (Mortgage &amp; Loan Interest)</span>
                      </div>
                    </td>
                  </tr>

                  {reportData?.breakdown?.financeCosts?.filter(matchItem).map((item) => (
                    <tr
                      key={item.category}
                      onClick={() => setActiveDrilldown({
                        title: `Finance Cost: ${item.category}`,
                        type: 'FINANCE_COST',
                        transactions: item.transactions,
                        total: item.total,
                      })}
                      className="hover:bg-indigo-50/50 dark:hover:bg-indigo-950/20 transition cursor-pointer group"
                      title="Click to view underlying transactions"
                    >
                      <td className="p-3 pl-6 font-medium text-slate-800 dark:text-slate-200">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400 group-hover:text-indigo-600">&bull;</span>
                          <span>{item.category}</span>
                        </div>
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center text-slate-500 tabular-nums">{item.count}</td>
                      <td className="p-3 text-right tabular-nums font-semibold text-indigo-700 dark:text-indigo-400">
                        {formatGBP(item.total)}
                      </td>
                      <td className="hidden sm:table-cell p-3 text-center">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 dark:text-indigo-300 group-hover:underline">
                          <span>Inspect</span>
                          <ChevronRight size={12} />
                        </span>
                      </td>
                    </tr>
                  ))}

                  <tr className="bg-indigo-50 dark:bg-indigo-950/40 font-black border-t-2 border-indigo-500/40 text-indigo-950 dark:text-indigo-200">
                    <td className="p-3 pl-6">Total Finance Costs</td>
                    <td className="hidden sm:table-cell p-3 text-center tabular-nums">
                      {reportData?.breakdown?.financeCosts?.reduce((sum, c) => sum + c.count, 0) || 0}
                    </td>
                    <td className="p-3 text-right tabular-nums font-extrabold text-indigo-700 dark:text-indigo-300">
                      {formatGBP(summary.financeCosts)}
                    </td>
                    <td className="hidden sm:table-cell"></td>
                  </tr>

                  {/* TOTAL OPERATING & FINANCE EXPENSES */}
                  <tr className="bg-slate-100 dark:bg-slate-800 font-black border-t-2 border-b-2 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white">
                    <td className="p-3.5">Total Operating &amp; Finance Expenses</td>
                    <td className="hidden sm:table-cell p-3.5 text-center tabular-nums text-slate-500">
                      {(reportData?.breakdown?.operatingExpenses?.reduce((s, c) => s + c.count, 0) || 0) +
                       (reportData?.breakdown?.financeCosts?.reduce((s, c) => s + c.count, 0) || 0)}
                    </td>
                    <td className="p-3.5 text-right tabular-nums font-black text-rose-700 dark:text-rose-400">
                      {formatGBP((summary.operatingExpenses || 0) + (summary.financeCosts || 0))}
                    </td>
                    <td className="hidden sm:table-cell"></td>
                  </tr>
                  {/* 4. CORPORATION TAX, paid out of profit */}
                  {reportData?.breakdown?.corporationTax?.length > 0 && (
                    <>
                      <tr className="bg-slate-100 dark:bg-slate-800 font-black border-t-2 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white">
                        <td className="p-3.5">Profit Before Tax</td>
                        <td className="hidden sm:table-cell"></td>
                        <td className="p-3.5 text-right tabular-nums font-black">{formatGBP(summary.profitBeforeTax)}</td>
                        <td className="hidden sm:table-cell"></td>
                      </tr>
                      {reportData.breakdown.corporationTax.filter(matchItem).map((item) => (
                        <tr
                          key={item.category}
                          onClick={() => setActiveDrilldown({ title: item.category, type: 'CORPORATION_TAX', transactions: item.transactions, total: item.total })}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition cursor-pointer group"
                          title="Click to view underlying transactions"
                        >
                          <td className="p-3 pl-6 font-medium text-slate-800 dark:text-slate-200">Less: {item.category}</td>
                          <td className="hidden sm:table-cell p-3 text-center text-slate-500 tabular-nums">{item.count}</td>
                          <td className="p-3 text-right tabular-nums font-semibold text-rose-700 dark:text-rose-400">{formatGBP(item.total)}</td>
                          <td className="hidden sm:table-cell p-3 text-center">
                            <span className="inline-flex items-center gap-1 text-xs font-bold group-hover:underline"><span>Inspect</span><ChevronRight size={12} /></span>
                          </td>
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>

                {/* NET PROFIT / NET LOSS BOTTOM LINE */}
                <tfoot className={`text-white font-black border-t-4 ${
                  summary.isProfit ? 'bg-emerald-900 border-emerald-500' : 'bg-rose-900 border-rose-500'
                }`}>
                  <tr className="no-hover">
                    <td className="p-4 !text-white">
                      <div className="flex items-center gap-2">
                        {summary.isProfit ? <TrendingUp size={20} className="shrink-0 !text-white" /> : <TrendingDown size={20} className="shrink-0 !text-white" />}
                        <span className="text-base !text-white">
                          {summary.isProfit ? 'Net Profit' : 'Net Loss'}{summary.corporationTax ? ' After Tax' : ''}
                        </span>
                      </div>
                    </td>
                    <td className="hidden sm:table-cell p-4 text-center tabular-nums !text-white">
                      {summary.totalTransactions} Total
                    </td>
                    <td className="p-4 text-right !text-white tabular-nums text-xl tracking-tight">
                      {summary.isProfit ? formatGBP(summary.netProfit) : `(${formatGBP(summary.netLoss)})`}
                    </td>
                    <td className="hidden sm:table-cell p-4 text-center !text-white text-xs font-black">
                      Margin: {Number(summary.netProfitMargin || 0).toFixed(1)}%
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* VIEW 2: PROPERTY PROFITABILITY MATRIX                                 */}
      {/* ===================================================================== */}
      {viewTab === 'PROPERTIES' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
              Property Performance &amp; Profitability Matrix
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
              Net operating profit per UK property asset with mortgage interest separated from principal repayments.
            </p>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-100/90 dark:bg-slate-800 text-slate-800 dark:text-slate-200 uppercase font-black border-b border-slate-200 dark:border-slate-700 tracking-wider">
                <tr>
                  <th className="p-3">Property Name / Address</th>
                  <th className="p-3 text-right">Rental Income (£)</th>
                  <th className="p-3 text-right">Other Income (£)</th>
                  <th className="p-3 text-right">Total Revenue (£)</th>
                  <th className="p-3 text-right">Operating Exp (£)</th>
                  <th className="p-3 text-right">Mortgage Interest (£)</th>
                  <th className="p-3 text-right">Total Exp (£)</th>
                  <th className="p-3 text-right">Net Profit / Loss (£)</th>
                  <th className="p-3 text-center">Margin (%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-medium text-slate-900 dark:text-slate-100">
                {reportData?.propertyProfitability?.map((p) => (
                  <tr key={String(p.propertyId)} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition">
                    <td className="p-3">
                      <div className="font-bold text-slate-900 dark:text-white">{p.name}</div>
                      {p.postcode && <div className="text-xs text-slate-500 tabular-nums">{p.postcode}</div>}
                    </td>
                    <td className="p-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                      {p.rentalIncome > 0 ? formatGBP(p.rentalIncome) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums text-slate-600 dark:text-slate-400">
                      {p.otherIncome > 0 ? formatGBP(p.otherIncome) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                      {p.totalIncome > 0 ? formatGBP(p.totalIncome) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums text-rose-600 dark:text-rose-400 font-semibold">
                      {p.operatingExpenses > 0 ? formatGBP(p.operatingExpenses) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums text-indigo-600 dark:text-indigo-400 font-semibold">
                      {p.financeCosts > 0 ? formatGBP(p.financeCosts) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums font-bold text-rose-700 dark:text-rose-300">
                      {p.totalExpenses > 0 ? formatGBP(p.totalExpenses) : '-'}
                    </td>
                    <td className={`p-3 text-right tabular-nums font-black ${
                      p.isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}>
                      {formatGBP(p.netProfit)}
                    </td>
                    <td className="p-3 text-center">
                      <span className={`px-2 py-0.5 rounded text-xs font-black ${
                        p.isProfit
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                      }`}>
                        {Number(p.profitMargin || 0).toFixed(1)}%
                      </span>
                    </td>
                  </tr>
                ))}

                {/* Company Unallocated Row */}
                {reportData?.companyUnallocated && (
                  <tr className="bg-slate-50 dark:bg-slate-800/30 italic text-slate-700 dark:text-slate-300">
                    <td className="p-3 font-semibold">{reportData.companyUnallocated.name}</td>
                    <td className="p-3 text-right tabular-nums">-</td>
                    <td className="p-3 text-right tabular-nums text-emerald-600">
                      {reportData.companyUnallocated.otherIncome > 0 ? formatGBP(reportData.companyUnallocated.otherIncome) : '-'}
                    </td>
                    <td className="p-3 text-right tabular-nums font-bold">
                      {formatGBP(reportData.companyUnallocated.totalIncome)}
                    </td>
                    <td className="p-3 text-right tabular-nums text-rose-600">
                      {formatGBP(reportData.companyUnallocated.operatingExpenses)}
                    </td>
                    <td className="p-3 text-right tabular-nums text-indigo-600">
                      {formatGBP(reportData.companyUnallocated.financeCosts)}
                    </td>
                    <td className="p-3 text-right tabular-nums font-bold text-rose-700">
                      {formatGBP(reportData.companyUnallocated.totalExpenses)}
                    </td>
                    <td className={`p-3 text-right tabular-nums font-black ${
                      reportData.companyUnallocated.isProfit ? 'text-emerald-600' : 'text-rose-600'
                    }`}>
                      {formatGBP(reportData.companyUnallocated.netProfit)}
                    </td>
                    <td className="p-3 text-center">-</td>
                  </tr>
                )}
              </tbody>

              <tfoot className="bg-slate-900 text-white font-black border-t-2 border-slate-700">
                <tr>
                  <td className="p-3.5 uppercase tracking-wider text-xs">Company Portfolio Total</td>
                  <td className="p-3.5 text-right tabular-nums text-emerald-300">{formatGBP(summary.totalIncome)}</td>
                  <td className="p-3.5 text-right tabular-nums text-slate-300">£0.00</td>
                  <td className="p-3.5 text-right tabular-nums text-emerald-300 font-bold">{formatGBP(summary.totalIncome)}</td>
                  <td className="p-3.5 text-right tabular-nums text-rose-300">{formatGBP(summary.operatingExpenses)}</td>
                  <td className="p-3.5 text-right tabular-nums text-indigo-300">{formatGBP(summary.financeCosts)}</td>
                  <td className="p-3.5 text-right tabular-nums text-rose-300 font-bold">{formatGBP(summary.totalExpenses)}</td>
                  <td className={`p-3.5 text-right tabular-nums text-sm ${
                    summary.isProfit ? 'text-emerald-300' : 'text-rose-300'
                  }`}>
                    {summary.isProfit ? formatGBP(summary.netProfit) : `(${formatGBP(summary.netLoss)})`}
                  </td>
                  <td className="p-3.5 text-center text-xs">{Number(summary.netProfitMargin || 0).toFixed(1)}%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* VIEW 3: MONTHLY & PERIOD TRENDS (CHARTS & HISTORICAL COMPARISON)     */}
      {/* ===================================================================== */}
      {viewTab === 'TRENDS' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-6">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
              Monthly Operational Performance &amp; Profit Trends
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
              Month-by-month revenue, expenditure, and net profit progression across the portfolio.
            </p>
          </div>

          {/* Responsive Visual Bar Trend Representation */}
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {reportData?.monthlyTrend?.map((m) => (
                <div
                  key={m.month}
                  className={`p-4 rounded-xl border transition ${
                    m.isProfit
                      ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-rose-50/40 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                      {m.monthLabel}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-xs font-black uppercase ${
                      m.isProfit
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                    }`}>
                      {m.isProfit ? 'PROFIT' : 'DEFICIT'}
                    </span>
                  </div>

                  <div className="space-y-1.5 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Revenue:</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">{formatGBP(m.income)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Operating Exp:</span>
                      <span className="font-semibold text-rose-600 dark:text-rose-400">{formatGBP(m.operatingExpenses)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Mortgage Interest:</span>
                      <span className="font-semibold text-indigo-600 dark:text-indigo-400">{formatGBP(m.financeCosts)}</span>
                    </div>
                    {m.corporationTax ? (
                      <div className="flex justify-between">
                        <span className="text-slate-500">Corporation Tax:</span>
                        <span className="font-semibold text-rose-600 dark:text-rose-400">{formatGBP(m.corporationTax)}</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between pt-1 border-t border-slate-200 dark:border-slate-700">
                      <span className="font-bold text-slate-700 dark:text-slate-300">Net Profit / Loss:</span>
                      <span className={`font-black ${m.isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                        {formatGBP(m.netProfit)}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs text-slate-400 pt-0.5">
                      <span>Cumulative YTD Net:</span>
                      <span className="font-semibold">{formatGBP(m.ytdNetProfit)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* VIEW 4: BALANCE SHEET EXCLUSIONS                                      */}
      {/* ===================================================================== */}
      {viewTab === 'EXCLUSIONS' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
              Balance Sheet Movements (Excluded from P&amp;L)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
              These {formatGBP(summary.totalExcluded)} transactions represent loans, capital assets, mortgage principal repayments, or internal transfers that correctly do not affect profit or loss.
            </p>
          </div>

          <div className="space-y-4">
            {reportData?.breakdown?.excluded?.map((item) => (
              <div
                key={item.classification}
                onClick={() => setActiveDrilldown({
                  title: `Excluded: ${item.reason}`,
                  type: 'EXCLUDED',
                  transactions: item.transactions,
                  total: item.total,
                })}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-indigo-400 transition cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-black text-sm text-slate-900 dark:text-white">{item.classification}</div>
                  <div className="text-slate-500 dark:text-slate-400 font-medium mt-0.5">{item.reason}</div>
                </div>
                <div className="flex items-center gap-4 shrink-0 tabular-nums">
                  <span className="text-slate-500 font-bold">{item.count} Vouchers</span>
                  <span className="font-black text-base text-slate-800 dark:text-slate-200">{formatGBP(item.total)}</span>
                  <button className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white font-bold transition">
                    View
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TRANSACTION DRILLDOWN MODAL                                           */}
      {/* ===================================================================== */}
      {activeDrilldown && (() => {
        const q = drilldownSearch.trim().toLowerCase();
        const filteredDrilldownTxns = (activeDrilldown.transactions || []).filter((tx) => {
          if (!q) return true;
          return [tx.voucherNo, tx.narration, tx.head, tx.subHead, tx.propertyName, tx.accountName, tx.amount]
            .some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q));
        });
        return (
        <ModalPortal isOpen={Boolean(activeDrilldown)} onClose={() => { setActiveDrilldown(null); setDrilldownSearch(''); }} zIndex="z-[9999]">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150" onClick={(e) => e.stopPropagation()}>
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/80">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800">
                  <Receipt size={18} />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                      {activeDrilldown.title}
                    </h3>
                    <span className="px-2 py-0.5 rounded text-xs font-black uppercase bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">
                      {filteredDrilldownTxns.length} Transactions
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-semibold mt-0.5">
                    Total Reconciled Amount: <span className="tabular-nums font-bold text-slate-900 dark:text-white">{formatGBP(activeDrilldown.total)}</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 sm:w-64">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={drilldownSearch}
                    onChange={(e) => setDrilldownSearch(e.target.value)}
                    placeholder="Search voucher, details, property..."
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-7 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {drilldownSearch && (
                    <button
                      type="button"
                      onClick={() => setDrilldownSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                      aria-label="Clear search"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
                <button
                  onClick={() => { setActiveDrilldown(null); setDrilldownSearch(''); }}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                  aria-label="Close modal"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Modal Table Content */}
            <div className="p-4 sm:p-6 overflow-y-auto space-y-4">
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-black uppercase tracking-wider">
                    <tr>
                      <th className="p-2.5">Date</th>
                      <th className="p-2.5">Voucher</th>
                      <th className="p-2.5">Particulars / Narration</th>
                      <th className="p-2.5">Property</th>
                      <th className="p-2.5">Account</th>
                      <th className="p-2.5 text-right">Debit (£)</th>
                      <th className="p-2.5 text-right">Credit (£)</th>
                      <th className="p-2.5 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-medium">
                    {filteredDrilldownTxns.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-6 text-center text-slate-400">
                          No transaction records found for this category head.
                        </td>
                      </tr>
                    ) : (
                      filteredDrilldownTxns.map((tx) => {
                        const isCredit = tx.direction === 'IN' || activeDrilldown.type === 'INCOME';
                        const amt = tx.pnlAmount ?? tx.amount;
                        return (
                        <tr key={tx._id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="p-2.5 tabular-nums whitespace-nowrap text-slate-500">
                            {formatUKDate(tx.date)}
                          </td>
                          <td className="p-2.5 tabular-nums font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                            {tx.voucherNo}
                          </td>
                          <td className="p-2.5 max-w-xs truncate" title={tx.narration}>
                            <div className="font-bold text-slate-900 dark:text-white truncate">{tx.narration}</div>
                            {tx.head && (
                              <span className="text-xs text-slate-400 font-semibold">{tx.head} &bull; {tx.subHead}</span>
                            )}
                          </td>
                          <td className="p-2.5 whitespace-nowrap text-slate-600 dark:text-slate-300">
                            {tx.propertyName || '-'}
                          </td>
                          <td className="p-2.5 whitespace-nowrap text-slate-500">{tx.accountName || '-'}</td>
                          <td className="p-2.5 text-right tabular-nums font-bold text-rose-700 dark:text-rose-400">
                            {!isCredit ? formatGBP(amt) : '-'}
                          </td>
                          <td className="p-2.5 text-right tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                            {isCredit ? formatGBP(amt) : '-'}
                          </td>
                          <td className="p-2.5 text-center whitespace-nowrap">
                            <button
                              onClick={() => setActiveVoucher(tx)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-bold text-xs transition cursor-pointer shadow-xs"
                            >
                              <Eye size={12} />
                              <span>Voucher</span>
                            </button>
                          </td>
                        </tr>
                      );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-end bg-slate-50/70 dark:bg-slate-900/80">
              <button
                onClick={() => { setActiveDrilldown(null); setDrilldownSearch(''); }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold text-xs transition cursor-pointer"
              >
                Close Drilldown
              </button>
            </div>
          </div>
        </ModalPortal>
        );
      })()}

      {/* Voucher Modal */}
      {activeVoucher && (
        <SingleVoucherPrintModal
          voucher={activeVoucher}
          selectedCompany={selectedCompany}
          onClose={() => setActiveVoucher(null)}
        />
      )}
    </div>
  );
}

export default ProfitLossPage;
