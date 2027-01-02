import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, FileSpreadsheet, FileText, Loader2, Mail, RefreshCw, Search, X } from 'lucide-react';
import EmailReportButton from './EmailReportButton.jsx';
import RentReminderModal from './RentReminderModal.jsx';
import { reportsAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

const TABS = [
  { label: 'Summary', tables: ['summary', 'summary-months'] },
  { label: 'Profit and Loss', tables: ['profit-and-loss'] },
  { label: 'Balance Sheet', tables: ['balance-sheet', 'balance-movements'] },
  { label: 'Rent Receipts', tables: ['rent-receipts'] },
  { label: 'Interest Payments', tables: ['interest-payments'] },
  { label: 'Where Entries Go', tables: ['mapping'] },
];

const ROW_STYLE = {
  heading: 'bg-slate-100 dark:bg-slate-800 font-bold text-slate-900 dark:text-white',
  total: 'bg-teal-50 dark:bg-teal-950/40 font-bold text-slate-900 dark:text-white',
  grand: 'bg-teal-100 dark:bg-teal-900/50 font-bold text-slate-900 dark:text-white',
  line: '',
};
// The first column stays in view while the months scroll, so it needs a solid background.
const FIRST_CELL = {
  heading: 'bg-slate-100 dark:bg-slate-800',
  total: 'bg-teal-50 dark:bg-teal-950',
  grand: 'bg-teal-100 dark:bg-teal-900',
  line: 'bg-white dark:bg-slate-900',
};
// Rent not paid at all, and rent paid in part.
const ROW_FILL = {
  red: 'bg-red-200 dark:bg-red-950 text-slate-900 dark:text-white',
  green: 'bg-green-200 dark:bg-green-950 text-slate-900 dark:text-white',
};

const show = (value, type) => {
  if (value === undefined || value === '') return '';
  return type === 'money' ? formatGBP(value, true) : value;
};

/** Columns that start unticked. */
const extraKeys = (columns) => columns.filter((column) => column.extra).map((column) => column.key);

/** Tick boxes for the columns that can be left out. Property always stays, or the figures would have no name. */
function ColumnPicker({ columns, hidden, onChange }) {
  const usual = extraKeys(columns);
  const isUsual = hidden.length === usual.length && usual.every((key) => hidden.includes(key));
  const toggle = (key) => onChange(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
  return (
    <fieldset className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-3">
      <legend className="px-1 text-xs font-semibold text-slate-700 dark:text-slate-300">Columns to show on screen, PDF and Excel</legend>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {columns.filter((column) => column.key).map(({ key, label }) => (
          <label key={key} className="inline-flex items-center gap-2 py-1 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
            <input type="checkbox" checked={!hidden.includes(key)} onChange={() => toggle(key)} className="h-4 w-4 accent-teal-700 cursor-pointer" />
            {label}
          </label>
        ))}
        {hidden.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="py-1 text-sm font-semibold text-teal-800 dark:text-teal-300 underline cursor-pointer">Show all</button>
        )}
        {!isUsual && (
          <button type="button" onClick={() => onChange(usual)} className="py-1 text-sm font-semibold text-teal-800 dark:text-teal-300 underline cursor-pointer">Usual columns</button>
        )}
      </div>
    </fieldset>
  );
}

function ReportTable({ table, hidden, searchQuery = '', onOpenLedger, onRemind }) {
  const columns = table.columns.map((column, i) => ({ ...column, i })).filter((column) => !hidden.includes(column.key));
  const note = [table.note, ...columns.map((column) => column.note)].filter(Boolean).join(' ');
  const q = searchQuery.trim().toLowerCase();
  const visibleRows = table.rows
    .filter((row) => !row.needs?.every((key) => hidden.includes(key)))
    .filter((row) => {
      if (!q || row.style !== 'line') return true;
      return row.cells.some((c) => c !== null && c !== undefined && String(c).toLowerCase().includes(q));
    });
  const cell = '!px-3 !py-2 !text-xs';
  const side = (type) => (type === 'text' ? 'text-left' : 'text-right tabular-nums whitespace-nowrap');
  return (
    <section className="space-y-2">
      <h3 className="text-base font-bold text-slate-900 dark:text-white">{table.title}</h3>
      {note && <p className="text-xs text-slate-600 dark:text-slate-400">{note}</p>}
      <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl" tabIndex={0} role="region" aria-label={table.title}>
        <table className="w-full text-xs text-slate-700 dark:text-slate-300">
          <thead className="border-b-2 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white">
            <tr>
              {columns.map(({ i, ...column }) => (
                <th key={i} scope="col" className={`${cell} font-bold ${side(column.type)} ${i === 0 ? 'sticky left-0 z-10 bg-white dark:bg-slate-900' : ''}`}>{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {visibleRows.map((row, r) => (
              <tr key={r} className={`no-hover ${ROW_FILL[row.fill] || ROW_STYLE[row.style]}`}>
                {columns.map(({ i, ...column }) => (
                  <td key={i} className={`${cell} ${side(column.type)} ${i === 0 ? `sticky left-0 z-10 min-w-36 sm:min-w-52 ${ROW_FILL[row.fill] || FIRST_CELL[row.style]}` : ''} ${column.wide ? 'min-w-64' : ''}`}>
                    {column.key === 'outstanding' && row.link?.owed && (
                      <button type="button" onClick={() => onRemind({ ...row.link, name: row.cells[0] })} title="Email a reminder" aria-label={`Email a reminder for ${row.cells[0]}`} className="mr-2.5 inline-flex rounded-md bg-teal-700 hover:bg-teal-800 !text-white p-1.5 align-middle cursor-pointer print:hidden"><Mail size={13} /></button>
                    )}
                    {row.link && i === 0 && onOpenLedger ? (
                      <button type="button" onClick={() => onOpenLedger(row.link)} title="Open the full ledger" className="text-left underline decoration-slate-400 underline-offset-2 hover:decoration-2 cursor-pointer">{row.cells[i]}</button>
                    ) : show(row.cells[i], column.type)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const FILES = [['pdf', 'PDF', FileText, 'bg-teal-700 hover:bg-teal-800'], ['excel', 'Excel', FileSpreadsheet, 'bg-emerald-700 hover:bg-emerald-800']];

const thisMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/** The owner's reports: summary, profit and loss, balance sheet, rent and interest, by month. */
export default function MonthlyReports({ selectedCompany, view = 'Summary', onOpenLedger }) {
  const [remind, setRemind] = useState(null); // the line whose reminder is open
  const [report, setReport] = useState(null);
  const [picked, setPicked] = useState(null); // null: the usual columns
  const [mode, setMode] = useState('month'); // 'month': one month, 'range': from one month to another
  const [period, setPeriod] = useState({ from: thisMonth(), to: thisMonth() });
  const [tableSearch, setTableSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState('');
  const [error, setError] = useState('');

  const load = async (chosen, forceRefresh = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await reportsAPI.getMonthlyReport(chosen, { forceRefresh });
      setReport(res.data);
      setPeriod({ from: res.data.from, to: res.data.to });
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'The reports could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReport(null);
    setMode('month');
    load({ from: thisMonth(), to: thisMonth() });
  }, [selectedCompany?.id]);

  const changeMode = (next) => {
    if (next === mode) return;
    setMode(next);
    // One month opens on the current month; from and to opens on the company's 12-month year.
    const chosen = next === 'month' || !report?.year ? { from: thisMonth(), to: thisMonth() } : report.year;
    setPeriod(chosen);
    load(chosen);
  };

  // Always the period on screen, even if the month boxes were changed since.
  // With a table, the file holds only that one report.
  const file = (format, table) => reportsAPI.downloadMonthlyReport(format, { from: report.from, to: report.to, hide: hidden.join(',') || undefined, table: table?.id }, selectedCompany?.slug, table?.title);
  const download = async (format, table) => {
    setDownloading(`${format}${table?.id || ''}`);
    setError('');
    try {
      await file(format, table);
    } catch (err) {
      setError(err.message || 'The file could not be downloaded.');
    } finally {
      setDownloading('');
    }
  };

  const tab = TABS.find(({ label }) => label === view) || TABS[0];
  const hidden = picked || extraKeys(report?.tables[0].columns || []);
  const failed = report?.checks.filter((check) => check.value !== 0) || [];
  const month = 'rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm text-slate-900 dark:text-white';
  const button = 'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition cursor-pointer disabled:opacity-50';

  const fileButtons = (table) => FILES.map(([format, label, Icon, color]) => (
    <button key={format} type="button" onClick={() => download(format, table)} disabled={!report || Boolean(downloading)} className={`${button} ${color} !text-white`}>
      {downloading === `${format}${table?.id || ''}` ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />} {label}
    </button>
  ));

  return (
    <div className="space-y-5">
      <form
        onSubmit={(e) => { e.preventDefault(); load(period, true); }}
        className="executive-card rounded-2xl p-4 flex flex-wrap items-end gap-3"
      >
        <fieldset className="text-xs font-semibold text-slate-600 dark:text-slate-300 space-y-1">
          <legend>Period</legend>
          <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden">
            {[['month', 'One month'], ['range', 'From – to']].map(([id, label]) => (
              <button
                key={id} type="button" aria-pressed={mode === id} disabled={loading} onClick={() => changeMode(id)}
                className={`px-3 py-2 text-sm font-semibold cursor-pointer disabled:opacity-60 ${mode === id ? 'bg-teal-700 !text-white' : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
        {(mode === 'month' ? [['from', 'Month']] : [['from', 'First month'], ['to', 'Last month (up to 12 months)']]).map(([key, label]) => (
          <label key={key} className="text-xs font-semibold text-slate-600 dark:text-slate-300 space-y-1">
            <span className="block">{label}</span>
            <input
              type="month" required value={period[key]} className={month}
              onChange={(e) => setPeriod(mode === 'month' ? { from: e.target.value, to: e.target.value } : { ...period, [key]: e.target.value })}
            />
          </label>
        ))}
        <button type="submit" disabled={loading} className={`${button} border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100`}>
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Show
        </button>
        <div role="group" aria-label="All reports in one file" className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">All reports in one file:</span>
          {fileButtons()}
          <div className="text-sm"><EmailReportButton disabled={!report} formats={[['PDF', () => file('pdf')], ['Excel', () => file('excel')]]} /></div>
        </div>
      </form>

      {error && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </p>
      )}
      {loading && !report && (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 size={18} className="animate-spin" /> Loading the reports...</div>
      )}

      {report && (
        <>
          <dl className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-3">
            {[
              ['Rent received', report.totals.rent], ['Running costs', report.totals.expenses], ['Mortgage interest', report.totals.interest],
              ['Profit before tax', report.totals.profitBeforeTax], ['Profit after tax', report.totals.profitAfterTax], ['Cash at bank', report.totals.cash],
            ].map(([label, value]) => (
              <div key={label} className="executive-card rounded-xl p-3.5 min-w-0">
                <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
                <dd className="mt-1 text-base font-bold tabular-nums text-slate-900 dark:text-white">{formatGBP(value)}</dd>
              </div>
            ))}
          </dl>

          {failed.length > 0 ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
              <strong className="flex items-center gap-2"><AlertCircle size={16} /> Please check these. They should be 0:</strong>
              <ul className="mt-1 list-disc pl-10">
                {failed.map((check) => <li key={check.label}>{check.label}: {check.type === 'money' ? formatGBP(check.value) : check.value}</li>)}
              </ul>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm text-emerald-800 dark:text-emerald-300"><CheckCircle2 size={16} /> All checks agree with the bank records.</p>
          )}

          <div className="executive-card rounded-2xl p-4 sm:p-5 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-sm text-slate-700 dark:text-slate-300">
                <strong>{report.companyName}</strong>, {tab.label === 'Balance Sheet' ? `as at ${formatUKDate(report.asAt)}` : report.periodLabel}
              </p>
              <div className="relative w-full sm:w-72 print:hidden">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder="Search property, head, line..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-7 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
                {tableSearch && (
                  <button
                    type="button"
                    onClick={() => setTableSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                    aria-label="Clear report search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
            {tab.tables.map((id) => report.tables.find((table) => table.id === id)).filter(Boolean).map((table) => (
              <React.Fragment key={table.id}>
                {table.columns.some((column) => column.key) && <ColumnPicker columns={table.columns} hidden={hidden} onChange={setPicked} />}
                <ReportTable table={table} hidden={hidden} searchQuery={tableSearch} onOpenLedger={onOpenLedger} onRemind={setRemind} />
                <div role="group" aria-label={`Download only ${table.title}`} className="flex flex-wrap items-center gap-2 print:hidden">
                  <span className="text-sm font-semibold text-slate-700 dark:text-slate-300">Only {table.title}:</span>
                  {fileButtons(table)}
                </div>
              </React.Fragment>
            ))}
          </div>
        </>
      )}
      {remind && <RentReminderModal place={remind} onClose={() => setRemind(null)} />}
    </div>
  );
}
