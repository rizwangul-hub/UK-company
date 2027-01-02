import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, Loader2, Search, X } from 'lucide-react';
import EntryActions from './EntryActions.jsx';
import ReportPeriodBar, { lastTwelveMonths } from './ReportPeriodBar.jsx';
import { reportsAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

const cell = '!px-3 !py-2';
const isMoney = (column) => column.type === 'money';

export function LedgerTable({ columns, ledger, from, onChanged, canEdit = true }) {
  const balance = columns.findIndex((column) => column.role === 'balance');
  const show = (value, i) => {
    if (i === balance) return formatGBP(value);
    if (isMoney(columns[i])) return value ? formatGBP(value) : '';
    return columns[i].type === 'date' ? formatUKDate(value) : value;
  };
  const line = (label, amountAt) => (
    <tr className="font-bold text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-800/60">
      {columns.map((column, i) => <td key={column.label} className={`${cell} ${isMoney(column) ? 'text-right tabular-nums whitespace-nowrap' : ''}`}>{i === 2 ? label : amountAt(i)}</td>)}
      {canEdit && <td className={`${cell} print:hidden`} />}
    </tr>
  );
  return (
    <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-700" tabIndex={0} role="region" aria-label={ledger.name}>
      {ledger.note && <p className="px-4 py-2 text-xs text-slate-600 dark:text-slate-400">{ledger.note}</p>}
      <table className="ledger-table w-full text-slate-800 dark:text-slate-200">
        <thead>
          <tr>
            {columns.map((column) => <th key={column.label} scope="col" className={`${cell} whitespace-nowrap ${isMoney(column) ? 'text-right' : 'text-left'}`}>{column.label}</th>)}
            {canEdit && <th scope="col" className={`${cell} text-center print:hidden`}>Action</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
          {ledger.start !== null && line(`Balance at ${formatUKDate(from)}`, (i) => (i === balance ? formatGBP(ledger.start) : ''))}
          {ledger.rows.map((row, r) => (
            <tr key={r}>
              {row.cells.map((value, i) => (
                <td key={columns[i].label} className={`${cell} ${isMoney(columns[i]) ? 'text-right tabular-nums whitespace-nowrap' : i < 2 ? 'whitespace-nowrap' : 'min-w-32'}`}>{show(value, i)}</td>
              ))}
              {canEdit && (
                <td className={`${cell} text-center whitespace-nowrap print:hidden`}>
                  <EntryActions transactionId={row.id} voucherNo={row.cells[1]} onChanged={onChanged} />
                </td>
              )}
            </tr>
          ))}
          {line('TOTAL', (i) => (i === balance ? formatGBP(ledger.end) : ledger.totals[i] === null ? '' : formatGBP(ledger.totals[i])))}
        </tbody>
      </table>
    </div>
  );
}

/** Every ledger of the company for one period: bank, income, expenses, properties, tenants, mortgages and the profit and loss. */
export default function AllLedgers({ selectedCompany }) {
  const [report, setReport] = useState(null);
  const [period, setPeriod] = useState(lastTwelveMonths);
  const [opened, setOpened] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchedLedgers = useMemo(() => {
    if (!report || !normalizedSearch) return [];
    const hits = [];
    for (const group of report.groups) {
      for (const ledger of group.ledgers) {
        const nameMatch =
          ledger.name.toLowerCase().includes(normalizedSearch) ||
          group.name.toLowerCase().includes(normalizedSearch) ||
          (ledger.note || '').toLowerCase().includes(normalizedSearch);
        const rowMatch = ledger.rows.some((row) =>
          row.cells.some((c) => c !== null && c !== undefined && String(c).toLowerCase().includes(normalizedSearch))
        );
        if (nameMatch || rowMatch) {
          hits.push({ groupName: group.name, ledger });
        }
      }
    }
    return hits;
  }, [report, normalizedSearch]);

  const openAndScrollTo = (id) => {
    setOpened(id);
    setTimeout(() => {
      const el = document.getElementById(`ledger-item-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const load = async (chosen, forceRefresh = false) => {
    setPeriod(chosen);
    setLoading(true);
    setError('');
    try {
      const res = await reportsAPI.getAllLedgers(chosen, { forceRefresh });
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

  const heading = 'flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer';
  const fold = (id, name, right, content) => {
    const isOpen = opened === id;
    return (
      <li key={id} id={`ledger-item-${id}`}>
        <button type="button" aria-expanded={isOpen} onClick={() => setOpened(isOpen ? '' : id)} className={heading}>
          <ChevronDown size={16} className={`shrink-0 text-slate-500 ${isOpen ? '' : '-rotate-90'}`} />
          <span className="flex-1 font-semibold">{name}</span>
          {right}
        </button>
        {isOpen && content()}
      </li>
    );
  };
  const figure = (label, amount) => (
    <span className="text-right">
      <span className="block font-semibold tabular-nums">{formatGBP(amount)}</span>
      <span className="block text-xs text-slate-600 dark:text-slate-400">{label}</span>
    </span>
  );
  const list = 'rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-700 overflow-hidden';

  return (
    <div className="space-y-5">
      <ReportPeriodBar
        period={period} onPeriod={setPeriod} onShow={load} loading={loading} onError={setError} hasFile={Boolean(report)}
        // Always the period on screen, even if the dates were changed since.
        file={(format) => reportsAPI.downloadAllLedgers(format, { from: report.from, to: report.to }, selectedCompany?.slug)}
      />

      {error && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </p>
      )}
      {loading && !report && (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 size={18} className="animate-spin" /> Loading every ledger...</div>
      )}

      {report && (
        <div className={`executive-card rounded-2xl p-4 sm:p-5 space-y-6 ${loading ? 'opacity-60' : ''}`}>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">All Ledger</h2>
              <p className="text-sm text-slate-700 dark:text-slate-300">
                <strong>{report.companyName}</strong>, {formatUKDate(report.from)} to {formatUKDate(report.to)}: {report.count} ledgers, {report.entryCount} entries. The PDF, the Excel file and the email contain all of them.
              </p>
            </div>
            <div className="relative w-full md:w-80 shrink-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any ledger, head, voucher, property..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-8 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                  aria-label="Clear ledger search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          {normalizedSearch && (
            <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/60 dark:bg-teal-950/30 p-3 space-y-2">
              <div className="text-xs font-bold text-teal-900 dark:text-teal-200">
                {matchedLedgers.length} matching {matchedLedgers.length === 1 ? 'ledger' : 'ledgers'} — click to open:
              </div>
              {matchedLedgers.length === 0 ? (
                <p className="text-xs text-slate-600 dark:text-slate-400">No ledger or entry matched &ldquo;{searchQuery.trim()}&rdquo;.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {matchedLedgers.slice(0, 24).map(({ groupName, ledger }) => (
                    <button
                      key={ledger.id}
                      type="button"
                      onClick={() => openAndScrollTo(ledger.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-teal-100 dark:hover:bg-teal-900/50 transition cursor-pointer"
                    >
                      <span className="text-[10px] uppercase tracking-wide text-teal-700 dark:text-teal-300">{groupName}:</span>
                      <span>{ledger.name}</span>
                      <span className="tabular-nums text-slate-500 dark:text-slate-400">({formatGBP(ledger.end)})</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <section className="space-y-2">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Profit and Loss</h3>
            <ul className={list}>
              {fold('profit-and-loss', 'Profit and Loss', figure('Profit after tax', report.profitAndLoss.at(-1).amount), () => (
                <dl className="border-t border-slate-200 dark:border-slate-700 px-4 py-3 text-sm text-slate-800 dark:text-slate-200">
                  {report.profitAndLoss.map(({ label, amount, style }, i) => (
                    <div key={i} className={`flex justify-between gap-6 py-1 ${style ? 'font-bold text-slate-900 dark:text-white' : 'pl-4'} ${style === 'total' ? 'border-t border-slate-300 dark:border-slate-600 mb-3' : ''}`}>
                      <dt>{label}</dt><dd className="tabular-nums">{amount === null ? '' : formatGBP(amount)}</dd>
                    </div>
                  ))}
                </dl>
              ))}
            </ul>
          </section>
          {report.groups.filter((group) => group.ledgers.length).map((group) => {
            const visibleLedgers = normalizedSearch
              ? group.ledgers.filter((l) => matchedLedgers.some((m) => m.ledger.id === l.id))
              : group.ledgers;
            if (!visibleLedgers.length) return null;
            return (
              <section key={group.key} className="space-y-2">
                <h3 className="flex justify-between gap-4 text-base font-bold text-slate-900 dark:text-white">
                  <span>{group.name}</span>{group.ledgers.length > 1 && <span className="tabular-nums">{formatGBP(group.total.amount)}</span>}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400">{group.note}</p>
                <ul className={list}>
                  {visibleLedgers.map((ledger) => fold(ledger.id, ledger.name, (
                    <>
                      <span className="text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">{ledger.count} {ledger.count === 1 ? 'entry' : 'entries'}</span>
                      <span className="min-w-32">{figure(ledger.figure, ledger.end)}</span>
                    </>
                  ), () => <LedgerTable columns={group.columns} ledger={ledger} from={report.from} onChanged={() => load({ from: report.from, to: report.to }, true)} />))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
