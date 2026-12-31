import { useState } from 'react';
import { FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react';
import EmailReportButton from './EmailReportButton.jsx';

const dayText = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export const lastTwelveMonths = () => {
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
const button = 'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition cursor-pointer disabled:opacity-50';
const plain = `${button} border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100`;

/** From and To dates with PDF, Excel and email. file(format) downloads the report on screen; onShow(period, isRefresh) loads one. */
export default function ReportPeriodBar({ period, onPeriod, onShow, loading, hasFile, file, onError }) {
  const [downloading, setDownloading] = useState('');
  const download = async (format) => {
    setDownloading(format);
    onError('');
    try {
      await file(format);
    } catch (err) {
      onError(err.message || 'The file could not be downloaded.');
    } finally {
      setDownloading('');
    }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); onShow(period, true); }} className="executive-card rounded-2xl p-4 flex flex-wrap items-end gap-3">
      {[['from', 'From'], ['to', 'To']].map(([key, label]) => (
        <label key={key} className="text-xs font-semibold text-slate-600 dark:text-slate-300 space-y-1">
          <span className="block">{label}</span>
          <input
            type="date" required value={period[key]} min={key === 'to' ? period.from : undefined}
            onChange={(e) => onPeriod({ ...period, [key]: e.target.value })}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm text-slate-900 dark:text-white"
          />
        </label>
      ))}
      <button type="submit" disabled={loading} className={plain}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Show</button>
      {QUICK.map(([label, dates]) => (
        <button key={label} type="button" disabled={loading} onClick={() => onShow(dates())} className={plain}>{label}</button>
      ))}
      <div className="flex gap-2 sm:ml-auto">
        {[['pdf', 'PDF', FileText, 'bg-teal-700 hover:bg-teal-800'], ['excel', 'Excel', FileSpreadsheet, 'bg-emerald-700 hover:bg-emerald-800']].map(([format, label, Icon, color]) => (
          <button key={format} type="button" onClick={() => download(format)} disabled={loading || !hasFile || Boolean(downloading)} className={`${button} ${color} !text-white`}>
            {downloading === format ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />} {label}
          </button>
        ))}
        <div className="text-sm"><EmailReportButton disabled={loading || !hasFile} formats={[['PDF', () => file('pdf')], ['Excel', () => file('excel')]]} /></div>
      </div>
    </form>
  );
}
