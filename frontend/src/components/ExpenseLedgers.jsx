import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, Loader2, Search, X } from 'lucide-react';
import EntryActions from './EntryActions.jsx';
import ReportPeriodBar, { lastTwelveMonths } from './ReportPeriodBar.jsx';
import { reportsAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

function LedgerTable({ ledger, onChanged }) {
  const cell = '!px-3 !py-2';
  return (
    <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-700" tabIndex={0} role="region" aria-label={ledger.name}>
      <table className="ledger-table w-full text-slate-800 dark:text-slate-200">
        <thead>
          <tr>
            {['Date', 'Voucher', 'Details', 'Property', 'Account', 'Debit', 'Credit', 'Balance'].map((label, i) => (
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
              <td className={`${cell} text-right tabular-nums font-semibold`}>{row.amount ? formatGBP(row.amount) : ''}</td>
              <td className={`${cell} text-right tabular-nums`}></td>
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
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchedLedgers = useMemo(() => {
    if (!report || !normalizedSearch) return [];
    return report.ledgers.filter((ledger) => {
      const nameMatch =
        ledger.name.toLowerCase().includes(normalizedSearch) ||
        ledger.group.toLowerCase().includes(normalizedSearch);
      const rowMatch = ledger.rows.some((r) =>
        [r.voucherNo, r.detail, r.property, r.account].some((v) => String(v || '').toLowerCase().includes(normalizedSearch))
      );
      return nameMatch || rowMatch;
    });
  }, [report, normalizedSearch]);

  const openAndScrollTo = (id) => {
    setOpened(id);
    setTimeout(() => {
      const el = document.getElementById(`expense-ledger-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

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

  return (
    <div className="space-y-5">
      <ReportPeriodBar
        period={period} onPeriod={setPeriod} onShow={load} loading={loading} onError={setError} hasFile={Boolean(report?.ledgers.length)}
        // Always the period on screen, even if the dates were changed since.
        file={(format) => reportsAPI.downloadExpenseLedgers(format, { from: report.from, to: report.to }, selectedCompany?.slug)}
      />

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
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <p className="text-sm text-slate-700 dark:text-slate-300">
                <strong>{report.companyName}</strong>, {formatUKDate(report.from)} to {formatUKDate(report.to)}
              </p>
              <p className="text-lg font-bold text-slate-900 dark:text-white">Total expenses: <span className="tabular-nums">{formatGBP(report.total)}</span></p>
            </div>
            <div className="relative w-full md:w-72 shrink-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search expense ledger or voucher..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-8 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                  aria-label="Clear expense ledger search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          {normalizedSearch && (
            <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/60 dark:bg-teal-950/30 p-3 flex flex-wrap gap-2">
              {matchedLedgers.length === 0 ? (
                <p className="text-xs text-slate-600 dark:text-slate-400">No expense ledger matched &ldquo;{searchQuery.trim()}&rdquo;.</p>
              ) : (
                matchedLedgers.map((ledger) => (
                  <button
                    key={ledger.id}
                    type="button"
                    onClick={() => openAndScrollTo(ledger.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-teal-100 dark:hover:bg-teal-900/50 transition cursor-pointer"
                  >
                    <span>{ledger.name}</span>
                    <span className="tabular-nums text-slate-500 dark:text-slate-400">({formatGBP(ledger.total)})</span>
                  </button>
                ))
              )}
            </div>
          )}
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
                {report.ledgers.filter((ledger) => ledger.group === group.name && (!normalizedSearch || matchedLedgers.some((m) => m.id === ledger.id))).map((ledger) => {
                  const isOpen = opened === ledger.id;
                  return (
                    <li key={ledger.id} id={`expense-ledger-${ledger.id}`}>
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
