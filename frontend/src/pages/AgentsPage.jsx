import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive, ArchiveRestore, Calendar, Check, Edit3, FileSpreadsheet, FileText, Loader2, Paperclip,
  Plus, PoundSterling, RefreshCw, Trash2, UserCheck, Wrench, X,
} from 'lucide-react';
import { agentsAPI, propertiesAPI } from '../services/api.js';
import { ModalPortal } from '../components/ModalPortal.jsx';
import { formatGBP, formatMonthLabel, formatUKDate, getCurrentMonth } from '../utils/formatters.js';
import { FileLink } from '../components/FileLink.jsx';

const TABS = [
  ['agents', 'Agents', UserCheck],
  ['payments', 'Monthly payments', PoundSterling],
  ['expenses', 'Agent expenses', Wrench],
];
const METHODS = { BANK_TRANSFER: 'Bank transfer', CASH: 'Cash', ONLINE: 'Online', OTHER: 'Other' };
const CATEGORIES = ['Repairs', 'Maintenance', 'Cleaning', 'Utilities', 'Certificates', 'Other'];
const STATUS = {
  PAID: ['Paid', 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'],
  APPROVED: ['Approved', 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'],
  PARTIAL: ['Part paid', 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'],
  OVERDUE: ['Overdue', 'bg-rose-500/10 text-rose-400 border-rose-500/20'],
  REJECTED: ['Rejected', 'bg-rose-500/10 text-rose-400 border-rose-500/20'],
  PENDING: ['Pending', 'bg-amber-500/10 text-amber-400 border-amber-500/20'],
};

const inputCls = 'w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 text-sm focus:outline-none focus:border-indigo-500';
const primaryCls = 'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
const plainCls = 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700/60 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

const localDate = () => {
  const now = new Date();
  return `${getCurrentMonth()}-${String(now.getDate()).padStart(2, '0')}`;
};
const errorText = (err) => err?.response?.data?.message || err?.message || 'Something went wrong. Please try again.';

function StatusPill({ status }) {
  const [label, cls] = STATUS[status] || STATUS.PENDING;
  return <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}>{label}</span>;
}

function Field({ label, children }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-slate-300">{label}</span>
      {children}
    </label>
  );
}

/** Form dialog: shows the save error inside the dialog and closes only on success. */
function FormModal({ title, submitLabel, onSubmit, onClose, wide, children }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSubmit();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  return (
    <ModalPortal onClose={saving ? undefined : onClose} closeOnBackdrop={false}>
      <form
        onSubmit={submit}
        className={`agents-dialog bg-slate-900 border border-slate-700/80 rounded-2xl w-full ${wide ? 'max-w-2xl' : 'max-w-md'} max-h-[90vh] flex flex-col shadow-2xl overflow-hidden`}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 shrink-0">
          <h2 className="text-sm font-bold text-white">{title}</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto">
          {children}
          {error && <p role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-800 shrink-0">
          <button type="button" onClick={onClose} disabled={saving} className={plainCls}>Cancel</button>
          <button type="submit" disabled={saving} className={primaryCls}>
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {submitLabel}
          </button>
        </div>
      </form>
    </ModalPortal>
  );
}

function AgentModal({ agent, agents, properties, onSaved, onClose }) {
  const [form, setForm] = useState({
    fullName: agent?.fullName || '',
    phone: agent?.phone || '',
    email: agent?.email || '',
    address: agent?.address || '',
    notes: agent?.notes || '',
  });
  const [links, setLinks] = useState(() => (agent?.properties || []).map((p) => ({
    propertyId: p.propertyId._id, monthlyAmount: String(p.monthlyAmount), dueDay: String(p.dueDay), startMonth: p.startMonth,
  })));
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setLink = (index, key, value) => setLinks((all) => all.map((l, i) => (i === index ? { ...l, [key]: value } : l)));

  const takenBy = new Map(agents.filter((a) => !a.isArchived && a._id !== agent?._id)
    .flatMap((a) => a.properties.map((p) => [p.propertyId._id, a.fullName])));
  const linkedHere = new Set(links.map((l) => l.propertyId));

  const save = async () => {
    const data = { ...form, ...(!agent?.isArchived && { properties: links }) };
    const res = agent ? await agentsAPI.update(agent._id, data) : await agentsAPI.create(data);
    onSaved(res.message);
  };

  return (
    <FormModal title={agent ? `Edit ${agent.fullName}` : 'Add agent'} submitLabel={agent ? 'Save changes' : 'Add agent'} onSubmit={save} onClose={onClose} wide>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Agent name"><input required autoFocus maxLength={150} value={form.fullName} onChange={set('fullName')} className={inputCls} /></Field>
        <Field label="Phone"><input type="tel" maxLength={50} value={form.phone} onChange={set('phone')} className={inputCls} /></Field>
        <Field label="Email"><input type="email" maxLength={200} value={form.email} onChange={set('email')} className={inputCls} /></Field>
        <Field label="Address"><input maxLength={500} value={form.address} onChange={set('address')} className={inputCls} /></Field>
      </div>
      <Field label="Notes"><textarea rows={2} maxLength={2000} value={form.notes} onChange={set('notes')} className={inputCls} /></Field>

      {agent?.isArchived ? (
        <p className="text-xs text-slate-400">Restore this agent to change their properties.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-white">Properties managed by this agent</h3>
            <button
              type="button"
              className={plainCls}
              onClick={() => setLinks((all) => [...all, { propertyId: '', monthlyAmount: '', dueDay: '1', startMonth: getCurrentMonth() }])}
            >
              <Plus className="w-3.5 h-3.5" /> Add property
            </button>
          </div>
          <p className="text-[11px] text-slate-400">The monthly amount is what the agent pays your company. It also shows as the management fee in the landlord report.</p>
          {links.map((link, i) => (
            <div key={i} className="p-3 rounded-xl border border-slate-800 space-y-2">
              <div className="flex items-end gap-2">
                <div className="flex-1 min-w-0">
                  <Field label="Property">
                    <select required value={link.propertyId} onChange={(e) => setLink(i, 'propertyId', e.target.value)} className={inputCls}>
                      <option value="">Choose a property</option>
                      {properties.map((p) => {
                        const other = takenBy.get(p._id);
                        return (
                          <option key={p._id} value={p._id} disabled={Boolean(other) || (linkedHere.has(p._id) && p._id !== link.propertyId)}>
                            {p.name}{other ? ` (with ${other})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </Field>
                </div>
                <button type="button" aria-label="Remove property" className={plainCls} onClick={() => setLinks((all) => all.filter((_, n) => n !== i))}>
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Field label="Monthly amount (£)"><input required type="number" min="0" step="0.01" value={link.monthlyAmount} onChange={(e) => setLink(i, 'monthlyAmount', e.target.value)} className={inputCls} /></Field>
                <Field label="Due day (1 to 28)"><input required type="number" min="1" max="28" value={link.dueDay} onChange={(e) => setLink(i, 'dueDay', e.target.value)} className={inputCls} /></Field>
                <Field label="Start month"><input required type="month" min="2020-01" value={link.startMonth} onChange={(e) => setLink(i, 'startMonth', e.target.value)} className={inputCls} /></Field>
              </div>
            </div>
          ))}
          {agent && <p className="text-[11px] text-slate-400">A new monthly amount applies to months not created yet. Months already listed under Monthly payments keep their amount.</p>}
        </div>
      )}
    </FormModal>
  );
}

function PaymentModal({ settlement, onSaved, onClose }) {
  const [form, setForm] = useState({ amount: String(settlement.remaining || ''), date: localDate(), method: 'BANK_TRANSFER', reference: '' });
  const [expected, setExpected] = useState(String(settlement.expected));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const run = async (key, fn) => {
    setBusy(key);
    setError('');
    try {
      onSaved((await fn()).message);
    } catch (err) {
      setError(errorText(err));
      setBusy('');
    }
  };
  return (
    <FormModal
      title={`${settlement.propertyName}, ${formatMonthLabel(settlement.billingMonth)}`}
      submitLabel="Record payment"
      onClose={onClose}
      onSubmit={async () => onSaved((await agentsAPI.addPayment(settlement._id, form)).message)}
    >
      <p className="text-xs text-slate-400">
        {settlement.agentName} owes {formatGBP(settlement.net)} after {formatGBP(settlement.expenses)} expenses. Remaining: <strong className="text-amber-400">{formatGBP(settlement.remaining)}</strong>
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount received (£)"><input required autoFocus type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} className={inputCls} /></Field>
        <Field label="Date"><input required type="date" value={form.date} onChange={set('date')} className={inputCls} /></Field>
        <Field label="Method">
          <select value={form.method} onChange={set('method')} className={inputCls}>
            {Object.entries(METHODS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
        <Field label="Reference"><input maxLength={200} value={form.reference} onChange={set('reference')} className={inputCls} /></Field>
      </div>

      {settlement.payments.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-bold text-white">Payments received</h3>
          {settlement.payments.map((p) => (
            <div key={p._id} className="flex items-center justify-between gap-2 text-xs text-slate-300">
              <span>{formatUKDate(p.date)} · {METHODS[p.method]}{p.reference ? ` · ${p.reference}` : ''}</span>
              <span className="flex items-center gap-2">
                <strong>{formatGBP(p.amount)}</strong>
                <button
                  type="button" aria-label="Remove payment" disabled={Boolean(busy)} className="text-rose-400 cursor-pointer disabled:opacity-50"
                  onClick={() => window.confirm(`Remove this ${formatGBP(p.amount)} payment?`) && run(p._id, () => agentsAPI.deletePayment(settlement._id, p._id))}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2 pt-3 border-t border-slate-800">
        <div className="flex-1"><Field label="Expected amount this month (£)"><input type="number" min="0" step="0.01" value={expected} onChange={(e) => setExpected(e.target.value)} className={inputCls} /></Field></div>
        <button
          type="button" className={plainCls}
          disabled={Boolean(busy) || expected === '' || Number(expected) === settlement.expected}
          onClick={() => run('expected', () => agentsAPI.updateSettlement(settlement._id, { expectedAmount: expected }))}
        >
          Update
        </button>
      </div>
      {error && <p role="alert" className="text-xs text-rose-400">{error}</p>}
    </FormModal>
  );
}

function ExpenseModal({ settlements, month, onSaved, onClose }) {
  const [form, setForm] = useState({ settlementId: '', date: localDate(), category: 'Repairs', description: '', amount: '' });
  const [receipt, setReceipt] = useState(null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = async () => {
    const data = new FormData();
    Object.entries(form).forEach(([key, value]) => data.append(key, value));
    if (receipt) data.append('receipt', receipt);
    onSaved((await agentsAPI.createExpense(data)).message);
  };
  return (
    <FormModal title={`Add agent expense, ${formatMonthLabel(month)}`} submitLabel="Add expense" onSubmit={save} onClose={onClose}>
      <Field label="Agent and property">
        <select required autoFocus value={form.settlementId} onChange={set('settlementId')} className={inputCls}>
          <option value="">Choose a property</option>
          {settlements.map((s) => <option key={s._id} value={s._id}>{s.agentName}: {s.propertyName}</option>)}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount (£)"><input required type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} className={inputCls} /></Field>
        <Field label="Date"><input required type="date" value={form.date} onChange={set('date')} className={inputCls} /></Field>
      </div>
      <Field label="Category">
        <select value={form.category} onChange={set('category')} className={inputCls}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
      </Field>
      <Field label="Description"><input required maxLength={1000} value={form.description} onChange={set('description')} className={inputCls} /></Field>
      <Field label="Receipt (JPG, PNG, WebP or PDF, up to 10 MB)">
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setReceipt(e.target.files?.[0] || null)} className={inputCls} />
      </Field>
      <p className="text-[11px] text-slate-400">The expense is deducted from what the agent owes once you approve it.</p>
    </FormModal>
  );
}

function Table({ headers, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs text-slate-300">
        <thead className="bg-slate-950/60 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
          <tr>{headers.map((h) => <th key={h} className={`py-3 px-4 ${h === 'Actions' ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60">{children}</tbody>
      </table>
    </div>
  );
}

function Empty({ icon: Icon, title, text }) {
  return (
    <div className="p-12 text-center space-y-2">
      <Icon className="w-9 h-9 text-slate-500 mx-auto" />
      <div className="text-sm font-semibold text-slate-300">{title}</div>
      <p className="text-xs text-slate-400 max-w-sm mx-auto">{text}</p>
    </div>
  );
}

export function AgentsPage({ selectedCompany }) {
  const [tab, setTab] = useState('agents');
  const [month, setMonth] = useState(getCurrentMonth());
  const [data, setData] = useState({ agents: [], settlements: [], totals: null, expenses: [] });
  const [properties, setProperties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [modal, setModal] = useState(null);

  const load = useCallback(async () => {
    // Agents first: this request creates any new monthly records the others then read
    const agents = await agentsAPI.getAll();
    const [settlements, expenses] = await Promise.all([agentsAPI.getSettlements({ month }), agentsAPI.getExpenses({ month })]);
    return { agents: agents.data.agents, ...settlements.data, expenses: expenses.data.expenses };
  }, [month]);

  const refresh = useCallback(async () => {
    try {
      setData(await load());
    } catch (err) {
      setNotice({ error: true, text: errorText(err) });
    }
  }, [load]);

  useEffect(() => {
    let current = true;
    setLoading(true);
    load()
      .then((next) => current && setData(next))
      .catch((err) => current && setNotice({ error: true, text: errorText(err) }))
      .finally(() => current && setLoading(false));
    return () => { current = false; };
  }, [load]);

  useEffect(() => {
    let current = true;
    propertiesAPI.getAll({})
      .then((res) => current && setProperties((res.data?.properties || []).filter((p) => p.isActive !== false)))
      .catch((err) => current && setNotice({ error: true, text: errorText(err) }));
    return () => { current = false; };
  }, []);

  const saved = (text) => {
    setModal(null);
    setNotice({ text });
    refresh();
  };
  const act = async (key, fn) => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fn();
      if (res?.message) setNotice({ text: res.message });
      await refresh();
    } catch (err) {
      setNotice({ error: true, text: errorText(err) });
    } finally {
      setBusy('');
    }
  };
  const download = async (agent, format) => {
    setBusy(`${agent._id}-${format}`);
    setNotice(null);
    try {
      await agentsAPI.downloadReport(agent, format);
    } catch (err) {
      setNotice({ error: true, text: errorText(err) });
    } finally {
      setBusy('');
    }
  };

  const { agents, settlements, totals, expenses } = data;
  const cards = [
    ['Expected from agents', totals?.expected, 'text-white'],
    ['Approved expenses', totals?.expenses, 'text-indigo-400'],
    ['Received', totals?.paid, 'text-emerald-400'],
    ['Remaining', totals?.remaining, 'text-amber-400'],
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Agent sections">
          {TABS.map(([id, label, Icon]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={tab === id ? primaryCls : plainCls}>
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 bg-slate-900/90 border border-slate-700/60 rounded-xl px-3 py-2 text-xs text-slate-300">
            <Calendar className="w-3.5 h-3.5 text-indigo-400" />
            <span className="sr-only">Month</span>
            <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="bg-transparent text-slate-200 focus:outline-none cursor-pointer" />
          </label>
          <button className={plainCls} disabled={busy === 'refresh'} onClick={() => act('refresh', async () => null)}>
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} /> Refresh
          </button>
          {tab === 'expenses' ? (
            <button className={primaryCls} disabled={!settlements.length} title={settlements.length ? undefined : 'No agent payments exist for this month'} onClick={() => setModal({ type: 'expense' })}>
              <Plus className="w-3.5 h-3.5" /> Add expense
            </button>
          ) : (
            <button className={primaryCls} onClick={() => setModal({ type: 'agent' })}><Plus className="w-3.5 h-3.5" /> Add agent</button>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${notice.error ? 'bg-rose-500/10 border-rose-500/20 text-rose-400' : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'}`}>
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss" className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {cards.map(([label, value, tone]) => (
          <div key={label} className="executive-card rounded-2xl p-4">
            <div className="text-xs font-medium text-slate-400">{label}</div>
            <div className={`font-display text-lg sm:text-2xl font-extrabold tabular-nums mt-1 ${tone}`}>{formatGBP(value)}</div>
            <div className="text-[11px] text-slate-400 mt-1">{formatMonthLabel(month)}</div>
          </div>
        ))}
      </div>

      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
        {loading ? (
          <div className="py-20 flex items-center justify-center text-slate-400 gap-2 text-xs"><Loader2 className="w-5 h-5 animate-spin" /> Loading agents...</div>
        ) : tab === 'agents' ? (
          agents.length === 0 ? (
            <Empty icon={UserCheck} title={`No agents yet for ${selectedCompany?.name || 'this company'}`} text="Add an agent and link the properties they manage. Their monthly payments are then created automatically." />
          ) : (
            <Table headers={['Agent', 'Properties', 'Monthly amount', 'Total paid', 'Total remaining', 'Actions']}>
              {agents.map((a) => (
                <tr key={a._id} className={a.isArchived ? 'opacity-60' : ''}>
                  <td className="py-3.5 px-4">
                    <div className="font-semibold text-white">{a.fullName}{a.isArchived && <span className="ml-2 text-[10px] text-slate-400">Archived</span>}</div>
                    <div className="text-[11px] text-slate-400">{[a.phone, a.email].filter(Boolean).join(' · ') || 'No contact details'}</div>
                  </td>
                  <td className="py-3.5 px-4 max-w-xs">{a.properties.map((p) => p.propertyId.name).join(', ') || 'None linked'}</td>
                  <td className="py-3.5 px-4 font-semibold">{formatGBP(a.isArchived ? 0 : a.properties.reduce((sum, p) => sum + p.monthlyAmount, 0))}</td>
                  <td className="py-3.5 px-4 font-semibold text-emerald-400">{formatGBP(a.totals.paid)}</td>
                  <td className="py-3.5 px-4 font-semibold text-amber-400">{formatGBP(a.totals.remaining)}</td>
                  <td className="py-3.5 px-4">
                    <div className="flex justify-end gap-1.5">
                      <button className={plainCls} disabled={Boolean(busy)} title="Excel report" aria-label={`Excel report for ${a.fullName}`} onClick={() => download(a, 'excel')}>
                        {busy === `${a._id}-excel` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />}
                      </button>
                      <button className={plainCls} disabled={Boolean(busy)} title="PDF report" aria-label={`PDF report for ${a.fullName}`} onClick={() => download(a, 'pdf')}>
                        {busy === `${a._id}-pdf` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5 text-rose-400" />}
                      </button>
                      <button className={plainCls} title="Edit" aria-label={`Edit ${a.fullName}`} onClick={() => setModal({ type: 'agent', agent: a })}><Edit3 className="w-3.5 h-3.5" /></button>
                      <button
                        className={plainCls} disabled={Boolean(busy)}
                        title={a.isArchived ? 'Restore' : 'Archive'} aria-label={`${a.isArchived ? 'Restore' : 'Archive'} ${a.fullName}`}
                        onClick={() => (a.isArchived || window.confirm(`Archive ${a.fullName}? No new monthly payments will be created. Past records are kept.`))
                          && act(a._id, () => agentsAPI.setArchived(a._id, !a.isArchived))}
                      >
                        {a.isArchived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          )
        ) : tab === 'payments' ? (
          settlements.length === 0 ? (
            <Empty icon={PoundSterling} title={`No agent payments for ${formatMonthLabel(month)}`} text="Monthly payments appear here once an agent has a linked property with a monthly amount." />
          ) : (
            <Table headers={['Agent', 'Property', 'Due', 'Expected', 'Expenses', 'Net due', 'Paid', 'Remaining', 'Status', 'Actions']}>
              {settlements.map((s) => (
                <tr key={s._id}>
                  <td className="py-3.5 px-4 font-semibold text-white">{s.agentName}</td>
                  <td className="py-3.5 px-4"><div>{s.propertyName}</div><div className="text-[11px] text-slate-400">{s.tenantName}</div></td>
                  <td className="py-3.5 px-4 whitespace-nowrap">{formatUKDate(s.dueDate)}</td>
                  <td className="py-3.5 px-4">{formatGBP(s.expected)}</td>
                  <td className="py-3.5 px-4">{formatGBP(s.expenses)}</td>
                  <td className="py-3.5 px-4 font-semibold">{formatGBP(s.net)}</td>
                  <td className="py-3.5 px-4 text-emerald-400 font-semibold">{formatGBP(s.paid)}{s.credit > 0 && <div className="text-[10px]">Credit {formatGBP(s.credit)}</div>}</td>
                  <td className="py-3.5 px-4 text-amber-400 font-semibold">{formatGBP(s.remaining)}</td>
                  <td className="py-3.5 px-4"><StatusPill status={s.status} /></td>
                  <td className="py-3.5 px-4 text-right">
                    <button className={s.status === 'PAID' ? plainCls : primaryCls} onClick={() => setModal({ type: 'payment', settlement: s })}>{s.status === 'PAID' ? 'View' : 'Record'}</button>
                  </td>
                </tr>
              ))}
            </Table>
          )
        ) : expenses.length === 0 ? (
          <Empty icon={Wrench} title={`No agent expenses for ${formatMonthLabel(month)}`} text="Add a repair or other cost the agent paid. Once approved, it is deducted from what they owe that month." />
        ) : (
          <Table headers={['Date', 'Agent', 'Property', 'Details', 'Amount', 'Status', 'Actions']}>
            {expenses.map((e) => (
              <tr key={e._id}>
                <td className="py-3.5 px-4 whitespace-nowrap">{formatUKDate(e.date)}</td>
                <td className="py-3.5 px-4 font-semibold text-white">{e.agentId?.fullName || 'Removed agent'}</td>
                <td className="py-3.5 px-4">{e.propertyId?.name || 'Removed property'}</td>
                <td className="py-3.5 px-4">
                  <div>{e.category}</div>
                  <div className="text-[11px] text-slate-400">{e.description}</div>
                  {e.receiptUrl && <FileLink url={e.receiptUrl} name={e.receiptFilename} className="inline-flex items-center gap-1 text-[11px] text-indigo-400"><Paperclip className="w-3 h-3" /> Receipt</FileLink>}
                </td>
                <td className="py-3.5 px-4 font-semibold">{formatGBP(e.amount)}</td>
                <td className="py-3.5 px-4"><StatusPill status={e.status} /></td>
                <td className="py-3.5 px-4">
                  <div className="flex justify-end gap-1.5">
                    {e.status !== 'APPROVED' && <button className={plainCls} disabled={Boolean(busy)} onClick={() => act(e._id, () => agentsAPI.setExpenseStatus(e._id, 'APPROVED'))}><Check className="w-3.5 h-3.5 text-emerald-400" /> Approve</button>}
                    {e.status !== 'REJECTED' && <button className={plainCls} disabled={Boolean(busy)} onClick={() => act(e._id, () => agentsAPI.setExpenseStatus(e._id, 'REJECTED'))}><X className="w-3.5 h-3.5 text-rose-400" /> Reject</button>}
                    <button className={plainCls} disabled={Boolean(busy)} aria-label="Delete expense" title="Delete" onClick={() => window.confirm(`Delete this ${formatGBP(e.amount)} expense?`) && act(e._id, () => agentsAPI.deleteExpense(e._id))}><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
      <p className="text-[11px] text-slate-400">Agent payments and expenses are kept separate from your bank accounts and Profit &amp; loss, so rent is not counted twice.</p>

      {modal?.type === 'agent' && <AgentModal agent={modal.agent} agents={agents} properties={properties} onSaved={saved} onClose={() => setModal(null)} />}
      {modal?.type === 'payment' && <PaymentModal settlement={modal.settlement} onSaved={saved} onClose={() => setModal(null)} />}
      {modal?.type === 'expense' && <ExpenseModal settlements={settlements} month={month} onSaved={saved} onClose={() => setModal(null)} />}
    </div>
  );
}

export default AgentsPage;
