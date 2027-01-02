import { useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { LedgerTable } from './AllLedgers.jsx';
import ReportPeriodBar, { lastTwelveMonths } from './ReportPeriodBar.jsx';
import { reportsAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

const cell = '!px-3 !py-2';
const number = `${cell} text-right tabular-nums whitespace-nowrap`;
const placeOf = (id) => `loan-${id.replace(/[^\w-]+/g, '-')}`;

function Balances({ group, onOpen }) {
  const figures = ({ start, received, paid, end }) => [start, received, paid, end].map((value, i) => <td key={i} className={`${number} ${i === 3 ? 'font-bold' : ''}`}>{formatGBP(value)}</td>);
  return (
    <section className="space-y-2">
      <h3 className="text-base font-bold text-slate-900 dark:text-white">{group.name}</h3>
      <p className="text-xs text-slate-600 dark:text-slate-400">{group.note}</p>
      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700" tabIndex={0} role="region" aria-label={`${group.name}: balances`}>
        <table className="ledger-table w-full text-slate-800 dark:text-slate-200">
          <thead>
            <tr>
              {['Company', 'Opening balance', 'Received', 'Paid', 'Closing balance', 'Who owes', 'Their own records'].map((label, i) => (
                <th key={label} scope="col" className={`${cell} whitespace-nowrap ${i > 0 && i < 5 ? 'text-right' : 'text-left'}`}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {group.ledgers.map((ledger) => (
              <tr key={ledger.id}>
                <td className={`${cell} min-w-44`}>
                  <button type="button" onClick={() => onOpen(ledger.id)} className="text-left font-semibold text-teal-800 dark:text-teal-300 underline underline-offset-2 cursor-pointer">{ledger.name}</button>
                </td>
                {figures({ start: ledger.start, received: ledger.totals[5], paid: ledger.totals[6], end: ledger.end })}
                <td className={`${cell} min-w-36 font-semibold`}>{ledger.position}</td>
                <td className={`${cell} min-w-28`}>{ledger.check}</td>
              </tr>
            ))}
            {group.ledgers.length > 1 && (
              <tr className="font-bold text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-800/60">
                <td className={cell}>TOTAL</td>{figures({ ...group.total, end: group.total.amount })}<td className={cell} /><td className={cell} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Loans between companies: every balance first, then the full ledger of each company. */
export default function CompanyLoans({ selectedCompany }) {
  const [report, setReport] = useState(null);
  const [period, setPeriod] = useState(lastTwelveMonths);
  const [all, setAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (chosen, forceRefresh = false, everyone = all) => {
    setPeriod(chosen);
    setAll(everyone);
    setLoading(true);
    setError('');
    try {
      const res = await reportsAPI.getCompanyLoans({ ...chosen, ...(everyone ? { all: 1 } : {}) }, { forceRefresh });
      setReport(res.data);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'The company loans could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReport(null);
    load(lastTwelveMonths(), false, false);
  }, [selectedCompany?.id]);

  const open = (id) => document.getElementById(placeOf(id))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // A company without a loan has only its line of zeros above.
  const withEntries = (group) => group.ledgers.filter((ledger) => ledger.count || ledger.start);

  return (
    <div className="space-y-5">
      <ReportPeriodBar
        period={period} onPeriod={setPeriod} onShow={(chosen, refresh) => load(chosen, refresh)} loading={loading} onError={setError} hasFile={Boolean(report)}
        file={(format) => reportsAPI.downloadCompanyLoans(format, { from: report.from, to: report.to, ...(report.all ? { all: 1 } : {}) }, report.all ? 'all_companies' : selectedCompany?.slug)}
      />
      <div role="group" aria-label="Companies in the report" className="inline-flex rounded-lg border border-slate-300 dark:border-slate-600 overflow-hidden text-sm font-semibold">
        {[[false, selectedCompany?.legalName || selectedCompany?.name || 'This company'], [true, 'All companies']].map(([value, label]) => (
          <button
            key={label} type="button" aria-pressed={all === value} disabled={loading} onClick={() => load(period, false, value)}
            className={`px-4 py-2 cursor-pointer ${all === value ? 'bg-teal-700 !text-white' : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100'}`}
          >{label}</button>
        ))}
      </div>

      {error && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200">
          <AlertCircle size={16} className="shrink-0" /> {error}
        </p>
      )}
      {loading && !report && (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 size={18} className="animate-spin" /> Loading the company loans...</div>
      )}

      {report && (
        <div className={`executive-card rounded-2xl p-4 sm:p-5 space-y-6 ${loading ? 'opacity-60' : ''}`}>
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">Intra Company Loans</h2>
            <p className="text-sm text-slate-700 dark:text-slate-300"><strong>{report.companyName}</strong>, {formatUKDate(report.from)} to {formatUKDate(report.to)}</p>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{report.note}</p>
          </div>
          {report.groups.map((group) => <Balances key={group.key} group={group} onOpen={open} />)}
          {report.groups.length === 0 && <p className="text-sm text-slate-700 dark:text-slate-300">No company loan is entered yet.</p>}

          {report.groups.some((group) => withEntries(group).length) && <h2 className="pt-2 text-lg font-bold text-slate-900 dark:text-white">Full ledger of each company</h2>}
          {report.groups.flatMap((group) => withEntries(group).map((ledger) => (
            <section key={ledger.id} id={placeOf(ledger.id)} className="scroll-mt-24 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              <h3 className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3 text-sm font-bold text-slate-900 dark:text-white">
                <span>{report.all ? `${group.name.split(':')[0]} with ${ledger.name}` : ledger.name}</span>
                <span className="tabular-nums">{ledger.position}</span>
              </h3>
              <LedgerTable
                columns={group.columns} ledger={ledger} from={report.from}
                // An entry can only be changed from inside its own company.
                canEdit={group.companyId === report.companyId} onChanged={() => load({ from: report.from, to: report.to }, true)}
              />
            </section>
          )))}
        </div>
      )}
    </div>
  );
}
