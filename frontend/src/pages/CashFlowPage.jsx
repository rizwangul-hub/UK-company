import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileSpreadsheet, FileText, ListPlus, Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { cashFlowAPI, propertiesAPI } from '../services/api.js';
import EmailReportButton from '../components/EmailReportButton.jsx';
import { ModalPortal } from '../components/ModalPortal.jsx';
import { formatMonthLabel, formatUKDate } from '../utils/formatters.js';

const TABS = ['Day by day', 'Money needed', 'Rent to collect', 'Month by month', 'Payments and rents'];
const IN_TYPES = ['Rent', 'Other income'];
const OUT_TYPES = ['Mortgage', 'Loan', 'Bill', 'Tax', 'Card', 'Other payment'];
const STATUS = {
  SHORT: ['Short', 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-800'],
  TIGHT: ['Tight', 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800'],
  OK: ['OK', 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-200 dark:border-emerald-800'],
};

const input = 'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm text-slate-900 dark:text-white';
const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
const plain = `${button} border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100`;
const primary = `${button} bg-teal-700 hover:bg-teal-800 !text-white`;
const cell = '!px-3 !py-2 !text-xs';
const figure = `${cell} text-right tabular-nums whitespace-nowrap`;

const gbp = (value) => `${value < 0 ? '-' : ''}£${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const orDash = (value) => (value ? gbp(value) : '-');
const dayOf = (date) => (date ? `${new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${formatUKDate(date)}` : '-');
const errorText = (err) => err?.response?.data?.message || err?.message || 'Something went wrong. Please try again.';
const idOf = (ref) => String(ref?._id ?? ref ?? '');

function Pill({ status }) {
  if (!STATUS[status]) return null;
  const [label, color] = STATUS[status];
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-bold ${color}`}>{label}</span>;
}

function Field({ label, children }) {
  return (
    <label className="block space-y-1 text-xs font-semibold text-slate-700 dark:text-slate-300">
      <span className="block">{label}</span>
      {children}
    </label>
  );
}

function Table({ label, heads, children }) {
  return (
    <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-xs text-slate-700 dark:text-slate-300">
        <thead className="border-b-2 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white">
          <tr>{heads.map(([name, right]) => <th key={name} scope="col" className={`${cell} font-bold ${right ? 'text-right' : 'text-left'}`}>{name}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">{children}</tbody>
      </table>
    </div>
  );
}

/** A small form in a dialog. A save error stays inside it, and it closes only when the save worked. */
function Dialog({ title, onClose, onSave, saveLabel = 'Save', extra, children }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const run = async (action) => {
    setSaving(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  return (
    <ModalPortal onClose={saving ? undefined : onClose} closeOnBackdrop={false}>
      <form
        onSubmit={(e) => { e.preventDefault(); run(onSave); }}
        className="w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 px-5 py-3.5">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">{title}</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 text-slate-600 dark:text-slate-300 cursor-pointer"><X size={18} /></button>
        </div>
        <div className="space-y-4 overflow-y-auto px-5 py-4">{children}</div>
        <div className="border-t border-slate-200 dark:border-slate-700 px-5 py-3.5 space-y-2">
          {error && <p role="alert" className="text-sm text-rose-800 dark:text-rose-300">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {extra && <button type="button" disabled={saving} onClick={() => run(extra.action)} className={`${plain} mr-auto`}>{extra.label}</button>}
            <button type="button" disabled={saving} onClick={onClose} className={plain}>Cancel</button>
            <button type="submit" disabled={saving} className={primary}>{saving && <Loader2 size={15} className="animate-spin" />} {saveLabel}</button>
          </div>
        </div>
      </form>
    </ModalPortal>
  );
}

/** Places to choose from. The property list gives each unit of a shared building as its own row. */
const placesOf = (rows) => {
  const places = [];
  for (const row of rows.filter((p) => p.isActive !== false)) {
    const propertyId = idOf(row.parentPropertyId || row._id);
    if (!row.isMultiUnitChild) { places.push({ propertyId, unitId: '', label: row.name }); continue; }
    if (!places.some((p) => p.propertyId === propertyId)) places.push({ propertyId, unitId: '', label: `${row.parentPropertyName || row.name}: whole building` });
    places.push({ propertyId, unitId: idOf(row.unitId || row._id), label: row.name });
  }
  return places;
};

function ItemDialog({ item, properties, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: '', direction: 'OUT', type: 'Bill', amount: '', frequency: 'MONTHLY', day: 1, from: '', until: '', nonWorkingDay: 'NEXT',
    isFlexible: false, isIncluded: true, payee: '', note: '', ...item, propertyId: idOf(item.propertyId), unitId: idOf(item.unitId),
  });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const places = placesOf(properties);
  const chosen = places.find((p) => p.propertyId === form.propertyId && p.unitId === form.unitId)
    || places.find((p) => p.propertyId === form.propertyId && !p.unitId);
  const once = form.frequency === 'ONCE';
  return (
    <Dialog
      title={item._id ? `Change ${item.name}` : 'Add a payment or rent'} onClose={onClose}
      onSave={async () => onSaved(await (item._id ? cashFlowAPI.updateItem(item._id, form) : cashFlowAPI.createItem(form)))}
    >
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Money in or out">
          <select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value, type: e.target.value === 'IN' ? 'Rent' : 'Bill' })} className={input}>
            <option value="OUT">Money out (we pay)</option>
            <option value="IN">Money in (we receive)</option>
          </select>
        </Field>
        <Field label="Type">
          <select value={form.type} onChange={set('type')} className={input}>{(form.direction === 'IN' ? IN_TYPES : OUT_TYPES).map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
        <Field label="Name"><input required maxLength={150} value={form.name} onChange={set('name')} className={input} /></Field>
        <Field label="Amount (£)"><input required type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} className={input} /></Field>
        <Field label="How often">
          <select value={form.frequency} onChange={set('frequency')} className={input}>
            <option value="MONTHLY">Every month</option><option value="QUARTERLY">Every 3 months</option><option value="ONCE">One time only</option>
          </select>
        </Field>
        {once
          ? <Field label="Date"><input required type="date" value={form.from} onChange={set('from')} className={input} /></Field>
          : <Field label="Usual day of the month (31 = last day)"><input required type="number" min="1" max="31" value={form.day} onChange={set('day')} className={input} /></Field>}
        {!once && (
          <>
            <Field label={form.frequency === 'QUARTERLY' ? 'First date' : 'Count from (optional)'}><input type="date" required={form.frequency === 'QUARTERLY'} value={form.from} onChange={set('from')} className={input} /></Field>
            <Field label="Stop after (optional)"><input type="date" value={form.until} onChange={set('until')} className={input} /></Field>
          </>
        )}
        <Field label="On a weekend or bank holiday">
          <select value={form.nonWorkingDay} onChange={set('nonWorkingDay')} className={input}><option value="NEXT">Next working day</option><option value="PREVIOUS">Working day before</option></select>
        </Field>
        <Field label={form.direction === 'IN' ? 'Payer (optional)' : 'Lender or payee (optional)'}><input maxLength={150} value={form.payee} onChange={set('payee')} className={input} /></Field>
        <Field label="Property (optional)">
          <select
            value={places.indexOf(chosen)} className={input}
            onChange={(e) => { const place = places[e.target.value]; setForm({ ...form, propertyId: place?.propertyId || '', unitId: place?.unitId || '' }); }}
          >
            <option value={-1}>None</option>{places.map((place, i) => <option key={i} value={i}>{place.label}</option>)}
          </select>
        </Field>
      </div>
      {form.direction === 'IN' && form.type === 'Rent' && <p className="text-xs text-slate-600 dark:text-slate-400">Choose the property, so rent that has already arrived is not counted again.</p>}
      <Field label="Note (optional)"><input maxLength={500} value={form.note} onChange={set('note')} className={input} /></Field>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-800 dark:text-slate-200">
        <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={form.isIncluded} onChange={set('isIncluded')} className="h-4 w-4 accent-teal-700" /> Count it in the forecast</label>
        {form.direction === 'OUT' && <label className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={form.isFlexible} onChange={set('isFlexible')} className="h-4 w-4 accent-teal-700" /> Flexible (it can wait)</label>}
      </div>
    </Dialog>
  );
}

/** Move or change one single payment or rent. */
function ChangeDialog({ event, onClose, onSaved }) {
  const fullAmount = Math.round((event.amount + event.received) * 100) / 100;
  const [form, setForm] = useState({ newDate: event.date, newAmount: fullAmount });
  const save = async (values) => onSaved(await cashFlowAPI.changeOnce(event.itemId, { date: event.normalDate, ...values }));
  return (
    <Dialog
      title={`${event.name}, ${formatUKDate(event.normalDate)}`} onClose={onClose}
      onSave={() => save({ 
        // Only what was really changed is saved, so later edits to the line still reach this month.
        newDate: form.newDate === event.date && !event.isChanged ? '' : form.newDate,
        newAmount: Number(form.newAmount) === fullAmount && !event.isChanged ? '' : form.newAmount,
      })}
      extra={event.isChanged ? { label: 'Back to normal', action: () => save({}) } : null}
    >
      <p className="text-sm text-slate-700 dark:text-slate-300">This changes only this one date. Every other month stays the same.</p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Date in the bank"><input required type="date" value={form.newDate} onChange={(e) => setForm({ ...form, newDate: e.target.value })} className={input} /></Field>
        <Field label="Amount (£). Type 0 if it is not coming"><input required type="number" min="0" step="0.01" value={form.newAmount} onChange={(e) => setForm({ ...form, newAmount: e.target.value })} className={input} /></Field>
      </div>
    </Dialog>
  );
}

function BalanceDialog({ report, onClose, onSaved }) {
  const [form, setForm] = useState({ typedBalance: report.balance, typedBalanceDate: report.balanceDate, cushion: report.cushion });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const balanceChanged = Number(form.typedBalance) !== report.balance || form.typedBalanceDate !== report.balanceDate;
  return (
    <Dialog
      title="Bank balance and cushion" onClose={onClose}
      onSave={async () => onSaved(await cashFlowAPI.saveSettings(balanceChanged ? form : { cushion: form.cushion }))}
      extra={report.balanceSource === 'TYPED' ? { label: "Use the system's balance", action: async () => onSaved(await cashFlowAPI.saveSettings({ typedBalance: null })) } : null}
    >
      <p className="text-sm text-slate-700 dark:text-slate-300">
        Type the balance from your bank app if the newest statement is not uploaded yet. Payments and rent up to this date are taken as already in it. When newer bank entries are uploaded, the system uses its own balance again.
      </p>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Bank balance (£)"><input required type="number" step="0.01" value={form.typedBalance} onChange={set('typedBalance')} className={input} /></Field>
        <Field label="At the close of"><input required type="date" min={report.lastEntry || undefined} max={report.today} value={form.typedBalanceDate} onChange={set('typedBalanceDate')} className={input} /></Field>
        <Field label="Safety cushion (£)"><input required type="number" min="0" step="0.01" value={form.cushion} onChange={set('cushion')} className={input} /></Field>
      </div>
      <p className="text-xs text-slate-600 dark:text-slate-400">A payment day that leaves less than the cushion is marked &quot;Tight&quot;.</p>
    </Dialog>
  );
}

function Events({ events, onPick }) {
  if (!events.length) return '-';
  return (
    <ul className="space-y-0.5">
      {events.map((e) => (
        <li key={`${e.itemId}${e.normalDate}`}>
          <button type="button" onClick={() => onPick(e)} title="Change this date or amount" className="text-left hover:underline cursor-pointer">
            {e.name} <span className="font-semibold tabular-nums whitespace-nowrap">{gbp(e.amount)}</span>
            {e.isFlexible && ' (flexible)'}{e.isChanged && ' (changed)'}{e.received > 0 && ` (${gbp(e.received)} already received)`}
          </button>
        </li>
      ))}
    </ul>
  );
}

function DayByDay({ report, onPick }) {
  const months = [...new Set(report.days.map((d) => d.date.slice(0, 7)))];
  if (!months.length) return <p className="text-sm text-slate-700 dark:text-slate-300">Nothing is planned in this period.</p>;
  return (
    <div className="space-y-6">
      <p className="text-xs text-slate-600 dark:text-slate-400">
        Payments leave early in the morning and rent arrives later, so &quot;Lowest&quot; is the balance after payments and before rent. Click a payment or rent to change its date or amount for that month only.
      </p>
      {months.map((month) => {
        const total = report.months.find((m) => m.month === month);
        return (
          <section key={month} className="space-y-2">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">{formatMonthLabel(month)}</h3>
            <Table label={formatMonthLabel(month)} heads={[['Date'], ['Money out', 1], ['Lowest', 1], ['Money in', 1], ['Balance', 1], ['Status'], ['What goes out'], ['What comes in']]}>
              {report.days.filter((d) => d.date.startsWith(month)).map((d) => (
                <tr key={d.date} className={`no-hover align-top ${d.status === 'SHORT' ? 'bg-rose-50 dark:bg-rose-950/40' : ''}`}>
                  <td className={`${cell} whitespace-nowrap font-semibold`}>{dayOf(d.date)}</td>
                  <td className={figure}>{orDash(d.mustPay)}</td>
                  <td className={`${figure} ${d.lowest < 0 ? 'font-bold text-rose-800 dark:text-rose-300' : ''}`}>{gbp(d.lowest)}</td>
                  <td className={figure}>{orDash(d.moneyIn)}</td>
                  <td className={`${figure} font-semibold ${d.closing < 0 ? 'text-rose-800 dark:text-rose-300' : ''}`}>{gbp(d.closing)}</td>
                  <td className={cell}><Pill status={d.status} /></td>
                  <td className={`${cell} min-w-56`}><Events events={d.events.filter((e) => e.direction === 'OUT')} onPick={onPick} /></td>
                  <td className={`${cell} min-w-56`}><Events events={d.events.filter((e) => e.direction === 'IN')} onPick={onPick} /></td>
                </tr>
              ))}
              <tr className="no-hover bg-teal-50 dark:bg-teal-950/40 font-bold text-slate-900 dark:text-white">
                <td className={cell}>Total</td><td className={figure}>{gbp(total.mustPay)}</td><td /><td className={figure}>{gbp(total.moneyIn)}</td><td className={figure}>{gbp(total.closing)}</td><td />
                <td className={cell}>{total.flexible > 0 ? `Flexible payments ${gbp(total.flexible)} are extra` : ''}</td><td />
              </tr>
            </Table>
          </section>
        );
      })}
    </div>
  );
}

function Plan({ items, onEdit, onDelete }) {
  return [['OUT', 'Money out'], ['IN', 'Money in']].map(([direction, title]) => {
    const own = items.filter((i) => i.direction === direction);
    return (
      <section key={direction} className="space-y-2">
        <h3 className="text-base font-bold text-slate-900 dark:text-white">{title}</h3>
        {own.length === 0 ? <p className="text-sm text-slate-700 dark:text-slate-300">Nothing added yet.</p> : (
          <Table label={title} heads={[['Name'], ['Type'], ['Amount', 1], ['When'], ['Payee or property'], ['Note'], ['Actions', 1]]}>
            {own.map((i) => (
              <tr key={i._id} className={i.isIncluded ? '' : 'text-slate-500 dark:text-slate-400'}>
                <td className={`${cell} font-semibold min-w-44`}>{i.name}{!i.isIncluded && ' (not counted)'}</td>
                <td className={cell}>{i.type}{i.isFlexible && ', flexible'}</td>
                <td className={figure}>{gbp(i.amount)}</td>
                <td className={`${cell} min-w-32`}>
                  {i.frequency === 'ONCE' ? formatUKDate(i.from) : `${i.day === 31 ? 'Last day' : `Day ${i.day}`}, ${i.frequency === 'QUARTERLY' ? 'every 3 months' : 'monthly'}`}
                  {i.frequency !== 'ONCE' && i.from && <span className="block">From {formatUKDate(i.from)}</span>}
                  {i.until && <span className="block">Until {formatUKDate(i.until)}</span>}
                </td>
                <td className={cell}>{i.payee || i.unitId?.unitName || i.propertyId?.name || '-'}</td>
                <td className={`${cell} min-w-44`}>{i.note || '-'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  <button type="button" onClick={() => onEdit(i)} aria-label={`Change ${i.name}`} className="p-1.5 text-teal-800 dark:text-teal-300 cursor-pointer"><Pencil size={15} /></button>
                  <button type="button" onClick={() => onDelete(i)} aria-label={`Remove ${i.name}`} className="p-1.5 text-rose-800 dark:text-rose-300 cursor-pointer"><Trash2 size={15} /></button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    );
  });
}

/** What must be paid and what should come in, date by date, and whether the money will be there. */
export function CashFlowPage({ selectedCompany }) {
  const [report, setReport] = useState(null);
  const [choice, setChoice] = useState({ to: '', late: '' });
  const [tab, setTab] = useState(0);
  const [properties, setProperties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const latest = useRef(0);

  const load = async (wanted) => {
    const request = ++latest.current;
    setLoading(true);
    setError('');
    try {
      const { data } = await cashFlowAPI.get({ to: wanted.to || undefined, late: wanted.late || undefined });
      if (request !== latest.current) return; // a newer request, or another company, has taken over
      setReport(data);
      setChoice({ to: data.toMonth, late: data.lateDays || '' });
    } catch (err) {
      if (request === latest.current) setError(errorText(err));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  };
  const shown = () => ({ to: report?.toMonth, late: report?.lateDays });

  useEffect(() => {
    setReport(null);
    setProperties([]);
    setNotice('');
    load({});
    propertiesAPI.getAll().then((res) => setProperties(res?.data?.properties || [])).catch(() => {});
  }, [selectedCompany?.id]);

  const saved = async (res) => {
    setDialog(null);
    setNotice(res.message);
    await load(shown());
  };
  const act = async (name, action) => {
    setBusy(name);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };
  const remove = (item) => {
    if (window.confirm(`Remove ${item.name} (${gbp(item.amount)}) from the cash flow plan? The ledger is not changed.`)) act('remove', async () => saved(await cashFlowAPI.deleteItem(item._id)));
  };

  const s = report?.summary;
  const cards = report ? [
    ['Bank balance', gbp(report.balance), `${formatUKDate(report.balanceDate)}${report.balanceSource === 'TYPED' ? ', typed in' : ', last bank entry'}`],
    ['Next payment', s.nextPayment ? gbp(s.nextPayment.amount) : '-', s.nextPayment ? dayOf(s.nextPayment.date) : 'Nothing to pay'],
    ['Lowest balance', s.lowest ? gbp(s.lowest.amount) : '-', s.lowest ? dayOf(s.lowest.date) : '', s.lowest?.amount < 0],
    ['Extra money needed', gbp(s.extraNeeded), s.extraBy ? `By ${dayOf(s.extraBy)}` : 'No day is short', s.extraNeeded > 0],
    ['Rent to collect now', gbp(report.collectTotal), `${report.collect.length} ${report.collect.length === 1 ? 'property' : 'properties'}, not in the forecast`],
  ] : [];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      <form onSubmit={(e) => { e.preventDefault(); setNotice(''); load(choice); }} className="executive-card rounded-2xl p-4 flex flex-wrap items-end gap-3">
        <Field label="Show up to the end of"><input type="month" required value={choice.to} onChange={(e) => setChoice({ ...choice, to: e.target.value })} className={input} /></Field>
        <Field label="Test: rent late by (days)"><input type="number" min="0" max="31" placeholder="0" value={choice.late} onChange={(e) => setChoice({ ...choice, late: e.target.value })} className={input} /></Field>
        <button type="submit" disabled={loading} className={plain}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Show</button>
        <button type="button" disabled={!report} onClick={() => setDialog({ kind: 'balance' })} className={plain}><Pencil size={15} /> Bank balance</button>
        <div className="flex gap-2 sm:ml-auto">
          {[['pdf', 'PDF', FileText], ['excel', 'Excel', FileSpreadsheet]].map(([format, label, Icon]) => (
            <button key={format} type="button" disabled={!report || Boolean(busy)} className={primary}
              onClick={() => act(format, () => cashFlowAPI.download(format, { to: report.toMonth, late: report.lateDays || undefined }, selectedCompany?.slug))}>
              {busy === format ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />} {label}
            </button>
          ))}
          <div className="text-sm"><EmailReportButton disabled={!report || Boolean(busy)} formats={[
            ['PDF', () => cashFlowAPI.download('pdf', { to: report.toMonth, late: report.lateDays || undefined }, selectedCompany?.slug)],
            ['Excel', () => cashFlowAPI.download('excel', { to: report.toMonth, late: report.lateDays || undefined }, selectedCompany?.slug)],
          ]} /></div>
        </div>
      </form>

      {error && <p role="alert" className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200"><AlertCircle size={16} className="shrink-0" /> {error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 text-sm text-emerald-800 dark:text-emerald-300"><CheckCircle2 size={16} className="shrink-0" /> {notice}</p>}
      {loading && !report && <div className="py-20 flex items-center justify-center gap-2 text-sm text-slate-600 dark:text-slate-400"><Loader2 size={18} className="animate-spin" /> Loading the cash flow...</div>}

      {report && (
        <>
          <dl className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {cards.map(([label, value, detail, bad]) => (
              <div key={label} className="executive-card rounded-xl p-3.5 min-w-0">
                <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
                <dd className={`mt-1 text-base font-bold tabular-nums ${bad ? 'text-rose-800 dark:text-rose-300' : 'text-slate-900 dark:text-white'}`}>{value}</dd>
                <dd className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{detail}</dd>
              </div>
            ))}
          </dl>

          {report.items.length === 0 ? (
            <p className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
              <AlertCircle size={16} className="shrink-0" /> No payments or rents are in the plan yet. Open the &quot;Payments and rents&quot; tab to add them.
            </p>
          ) : s.extraNeeded > 0 ? (
            <p className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-900 dark:text-rose-200">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <span>
                <strong>{gbp(s.extraNeeded)} more is needed in the bank by the evening of {dayOf(s.extraBy)}.</strong>{' '}
                {s.shortDays === 1 ? '1 day is' : `${s.shortDays} days are`} short, starting {dayOf(s.firstShort)}.{' '}
                {report.collectTotal > 0 && `Tenants owe ${gbp(report.collectTotal)} now${report.collectTotal >= s.extraNeeded ? ', which would cover it if collected in time' : ', which does not cover it all'}.`}{' '}
                {report.collectTotal > 0 && <button type="button" onClick={() => setTab(2)} className="font-bold underline cursor-pointer">See who to ask</button>}
              </span>
            </p>
          ) : (
            <p className="flex items-center gap-2 text-sm text-emerald-800 dark:text-emerald-300"><CheckCircle2 size={16} className="shrink-0" /> Every payment in this period is covered if the rent arrives on its usual day.</p>
          )}
          {report.entriesAreOld && (
            <p className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
              <AlertCircle size={16} className="shrink-0" /> The balance is from {formatUKDate(report.balanceDate)}. Upload the newest bank statement, or type today&apos;s balance.
            </p>
          )}

          <div className="executive-card rounded-2xl p-4 sm:p-5 space-y-5">
            <div className="flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-700" role="tablist" aria-label="Cash flow">
              {TABS.map((label, i) => (
                <button key={label} type="button" role="tab" aria-selected={tab === i} onClick={() => setTab(i)}
                  className={`shrink-0 px-3.5 py-2.5 text-sm font-semibold border-b-2 cursor-pointer ${tab === i ? 'border-teal-700 text-teal-800 dark:text-teal-300' : 'border-transparent text-slate-600 dark:text-slate-400'}`}>
                  {label}
                </button>
              ))}
            </div>

            {tab === 0 && <DayByDay report={report} onPick={(event) => setDialog({ kind: 'change', event })} />}

            {tab === 1 && (
              <Table label="Money needed" heads={[['Money in bank by (evening)'], ['Payment date'], ['Going out', 1], ['Balance before', 1], ['Left after', 1], ['Extra needed', 1], ['Status'], ['What is being paid']]}>
                {report.payments.map((p) => (
                  <tr key={p.date} className="align-top">
                    <td className={`${cell} whitespace-nowrap font-semibold`}>{dayOf(p.moneyBy)}</td><td className={`${cell} whitespace-nowrap`}>{dayOf(p.date)}</td>
                    <td className={figure}>{gbp(p.amount)}</td><td className={figure}>{gbp(p.before)}</td><td className={figure}>{gbp(p.left)}</td>
                    <td className={`${figure} font-bold`}>{orDash(p.extra)}</td><td className={cell}><Pill status={p.status} /></td>
                    <td className={`${cell} min-w-56`}><Events events={p.events} onPick={(event) => setDialog({ kind: 'change', event })} /></td>
                  </tr>
                ))}
              </Table>
            )}

            {tab === 2 && (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">Rent still owed on {formatUKDate(report.collectAsAt)}, biggest first. This old rent is not counted in the forecast, so collecting it is extra money.</p>
                {report.collect.length === 0 ? <p className="text-sm text-slate-700 dark:text-slate-300">No rent is overdue.</p> : (
                  <Table label="Rent to collect" heads={[['Property'], ['Tenant'], ['Phone'], ['Owed', 1], ['For the rent due'], ['Next rent expected']]}>
                    {report.collect.map((c, i) => (
                      <tr key={i} className="align-top">
                        <td className={`${cell} font-semibold min-w-44`}>{c.place}</td>
                        <td className={cell}>{c.hasLease ? c.tenant : 'No lease in the system'}</td>
                        <td className={`${cell} whitespace-nowrap`}>{c.phone ? <a href={`tel:${c.phone}`} className="underline">{c.phone}</a> : '-'}</td>
                        <td className={`${figure} font-bold`}>{gbp(c.amount)}</td>
                        <td className={`${cell} min-w-44`}>{c.unpaid.length ? c.unpaid.map((u) => <span key={u.due} className="block">{formatUKDate(u.due)}: {gbp(u.amount)}</span>) : 'Older balance'}</td>
                        <td className={`${cell} whitespace-nowrap`}>{c.next ? `${formatUKDate(c.next.date)}: ${gbp(c.next.amount)}` : '-'}</td>
                      </tr>
                    ))}
                    <tr className="no-hover bg-teal-50 dark:bg-teal-950/40 font-bold text-slate-900 dark:text-white"><td className={cell} colSpan={3}>Total</td><td className={figure}>{gbp(report.collectTotal)}</td><td colSpan={2} /></tr>
                  </Table>
                )}
              </div>
            )}

            {tab === 3 && (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">Flexible payments can wait (for example card, storage and repairs). The last column shows the balance if they are paid as well.</p>
                <Table label="Month by month" heads={[['Month'], ['Money in', 1], ['Must pay', 1], ['Flexible payments', 1], ['End balance', 1], ['Short days', 1], ['End balance after flexible', 1]]}>
                  {report.months.map((m) => (
                    <tr key={m.month}>
                      <td className={`${cell} font-semibold`}>{formatMonthLabel(m.month)}</td><td className={figure}>{orDash(m.moneyIn)}</td><td className={figure}>{orDash(m.mustPay)}</td><td className={figure}>{orDash(m.flexible)}</td>
                      <td className={`${figure} font-bold`}>{gbp(m.closing)}</td><td className={figure}>{m.shortDays || '-'}</td><td className={`${figure} ${m.closingAll < 0 ? 'text-rose-800 dark:text-rose-300 font-bold' : ''}`}>{gbp(m.closingAll)}</td>
                    </tr>
                  ))}
                </Table>
              </div>
            )}

            {tab === 4 && (
              <div className="space-y-5">
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setDialog({ kind: 'item', item: {} })} className={primary}><Plus size={15} /> Add a payment or rent</button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => act('records', async () => saved(await cashFlowAPI.addFromRecords()))} className={plain}>
                    {busy === 'records' ? <Loader2 size={15} className="animate-spin" /> : <ListPlus size={15} />} Add missing leases and mortgages
                  </button>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">This list is only a plan. It never changes the ledger or the bank balance.</p>
                <Plan items={report.items} onEdit={(item) => setDialog({ kind: 'item', item })} onDelete={remove} />
              </div>
            )}
          </div>
        </>
      )}

      {dialog?.kind === 'item' && <ItemDialog item={dialog.item} properties={properties} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'change' && <ChangeDialog event={dialog.event} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'balance' && <BalanceDialog report={report} onClose={() => setDialog(null)} onSaved={saved} />}
    </div>
  );
}

export default CashFlowPage;
