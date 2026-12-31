import React, { useEffect, useState } from 'react';
import { AlertCircle, ChevronDown, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react';
import EntryActions from './EntryActions.jsx';
import EmailReportButton from './EmailReportButton.jsx';
import { reportsAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

const dayText = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const lastTwelveMonths = () => {
  const today = new Date();
  return { from: dayText(new Date(today.getFullYear() - 1, today.getMonth(), today.getDate() + 1)), to: dayText(today) };
};
const calendarYear = (back) => {
  const year = new Date().getFullYear() - back;
  return { from: `${year}-01-01`, to: `${year}-12-31` };
};
const QUICK = [
  ['Last 12 months', lastTwelveMonths],
  ['This year', () => calendarYear(0)],
  ['Last year', () => calendarYear(1)],
];

function LedgerTable({ ledger, onChanged }) {
  const cell = '!px-3 !py-2';
  return (
    <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-700" tabIndex={0} role="region" aria-label={ledger.name}>
      <table className="ledger-table w-full text-slate-800 dark:text-slate-200">
        <thead>
          <tr>
            {['Date', 'Voucher', 'Details', 'Property', 'Paid from', 'Amount', 'Running total'].map((label, i) => (
              <th key={label} scope="col" className={`${cell} whitespace-nowrap ${i > 4 ? 'text-right' : 'text-left'}`}>{label}</th>
            ))}
            <th scope="col" className={`${cell} text-center print:hidden`}>Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
          {ledger.rows.map((row) => (
            <tr key={row.id}>
              <td className={`${cell} whitespace-nowrap`}>{formatUKDate(row.date)}</td>
              <td className={`${cell} whitespace-nowrap`}>{row.voucherNo}</td>
              <td className={`${cell} min-w-56`}>{row.detail}</td>
              <td className={`${cell} min-w-36`}>{row.property}</td>
              <td className={cell}>{row.account}</td>
              <td className={`${cell} text-right tabular-nums font-semibold`}>{formatGBP(row.amount)}</td>
              <td className={`${cell} text-right tabular-nums`}>{formatGBP(row.running)}</td>
              <td className={`${cell} text-center whitespace-nowrap print:hidden`}>
                <EntryActions transactionId={row.id} voucherNo={row.voucherNo} onChanged={onChanged} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every expense in a period, each with its own ledger. In Excel each one is a separate tab. */
export default function ExpenseLedgers({ selectedCompany }) {
  const [report, setReport] = useState(null);
  const [period, setPeriod] = useState(lastTwelveMonths);
  const [opened, setOpened] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState('');
  const [error, setError] = useState('');

  const load = async (chosen, forceRefresh = false) => {
    setPeriod(chosen);
    setLoading(true);
    setError('');
    try {
      const res = await reportsAPI.getExpenseLedgers(chosen, { forceRefresh });
      setReport(res.data);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'The ledgers could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReport(null);
    load(lastTwelveMonths());
  }, [selectedCompany?.id]);

  // Always the period on screen, even if the dates were changed since.
  const file = (format) => reportsAPI.downloadExpenseLedgers(format, { from: report.from, to: report.to }, selectedCompany?.slug);
  const download = async (format) => {
    setDownloading(format);
    setError('');
    try {
      await file(format);
    } catch (err) {
      setError(err.message || 'The file could not be downloaded.');
    } finally {
      setDownloading('');
    }
  };

  const button = 'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition cursor-pointer disabled:opacity-50';
  const plain = `${button} border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100`;

  return (
    <div className="space-y-5">
      <form onSubmit={(e) => { e.preventDefault(); load(period, true); }} className="executive-card rounded-2xl p-4 flex flex-wrap items-end gap-3">
        {[['from', 'From'], ['to', 'To']].map(([key, label]) => (
          <label key={key} className="text-xs font-semibold text-slate-600 dark:text-slate-300 space-y-1">
            <span className="block">{label}</span>
            <input
              type="date" required value={period[key]} min={key === 'to' ? period.from : undefined}
              onChange={(e) => setPeriod({ ...period, [key]: e.target.value })}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm text-slate-900 dark:text-white"
            />
          </label>
        ))}
        <button type="submit" disabled={loading} className={plain}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Show</button>
        {QUICK.map(([label, dates]) => (
          <button key={label} type="button" disabled={loading} onClick={() => load(dates())} className={plain}>{label}</button>
        ))}
        <div className="flex gap-2 sm:ml-auto">
          {[['pdf', 'PDF', FileText, 'bg-teal-700 hover:bg-teal-800'], ['excel', 'Excel', FileSpreadsheet, 'bg-emerald-700 hover:bg-emerald-800']].map(([format, label, Icon, color]) => (
            <button key={format} type="button" onClick={() => download(format)} disabled={loading || !report?.ledgers.length || Boolean(downloading)} className={`${button} ${color} !text-white`}>
              {downloading === format ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />} {label}
            </button>
          ))}
          <div className="text-sm"><EmailReportButton disabled={loading || !report?.ledgers.length} formats={[['PDF', () => file('pdf')], ['Excel', () => file('excel')]]} /></div>
        </div>
      </form>

      {error && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </p>
      )}
      {loading && !report && (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 size={18} className="animate-spin" /> Loading the ledgers...</div>
      )}

      {report && (
        <div className="executive-card rounded-2xl p-4 sm:p-5 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              <strong>{report.companyName}</strong>, {formatUKDate(report.from)} to {formatUKDate(report.to)}
            </p>
            <p className="text-lg font-bold text-slate-900 dark:text-white">Total expenses: <span className="tabular-nums">{formatGBP(report.total)}</span></p>
          </div>
          {report.toReview.count > 0 && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
              {report.toReview.count} entries ({formatGBP(report.toReview.total)}) have no category yet and are not included.
            </p>
          )}
          {!report.ledgers.length && <p className="py-10 text-center text-sm text-slate-600 dark:text-slate-400">No expenses in this period.</p>}
          {report.groups.map((group) => (
            <section key={group.name} className="space-y-2">
              <h3 className="flex justify-between gap-4 text-base font-bold text-slate-900 dark:text-white">
                <span>{group.name}</span><span className="tabular-nums">{formatGBP(group.total)}</span>
              </h3>
              <ul className="rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-700 overflow-hidden">
                {report.ledgers.filter((ledger) => ledger.group === group.name).map((ledger) => {
                  const isOpen = opened === ledger.id;
                  return (
                    <li key={ledger.id}>
                      <button
                        type="button" aria-expanded={isOpen} onClick={() => setOpened(isOpen ? '' : ledger.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <ChevronDown size={16} className={`shrink-0 text-slate-500 ${isOpen ? '' : '-rotate-90'}`} />
                        <span className="flex-1 font-semibold">{ledger.name}</span>
                        <span className="text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">{ledger.count} {ledger.count === 1 ? 'entry' : 'entries'}</span>
                        <span className="w-28 text-right font-semibold tabular-nums">{formatGBP(ledger.total)}</span>
                      </button>
                      {isOpen && <LedgerTable ledger={ledger} onChanged={() => load({ from: report.from, to: report.to }, true)} />}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
