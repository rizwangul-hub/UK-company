import React, { useMemo, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { ModalPortal } from './ModalPortal.jsx';
import { ledgerAPI } from '../services/api.js';
import { formatGBP } from '../utils/formatters.js';

const idOf = (ref) => String(ref?._id || ref || '');
const LABEL = 'block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5';
const FIELD = 'w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 font-medium focus:border-violet-500 focus:outline-none';
const COST_TYPES = ['OPERATING_EXPENSE', 'EXPENSE', 'FINANCE_COST'];
const kindOf = (head) => (head.type === 'INCOME' || head.isRentalHead ? 'income' : COST_TYPES.includes(head.type) ? 'cost' : '');

/** Every head of the company: sub heads under their own head, then the heads that stand alone. */
const groupHeads = (categories) => {
  const children = categories.filter((c) => c.parentCategoryId);
  const names = new Set(children.map((c) => c.name.trim().toLowerCase()));
  const tops = categories.filter((c) => !c.parentCategoryId);
  const byName = (a, b) => a.name.localeCompare(b.name);
  const groups = tops
    .map((top) => ({ top, options: children.filter((c) => idOf(c.parentCategoryId) === idOf(top)).sort(byName) }))
    .filter((g) => g.options.length)
    .sort((a, b) => (b.top.type === 'INCOME') - (a.top.type === 'INCOME') || byName(a.top, b.top))
    .map((g) => ({ label: g.top.name, options: g.options }));
  const withChildren = new Set(children.map((c) => idOf(c.parentCategoryId)));
  const alone = tops.filter((c) => !withChildren.has(idOf(c)) && !names.has(c.name.trim().toLowerCase())).sort(byName);
  return alone.length ? [...groups, { label: 'Other heads', options: alone }] : groups;
};

function HeadSelect({ label, hint, groups, value, exclude, onChange }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
      <label className="block">
        <span className={LABEL}>{label} <span className="text-rose-400">*</span></span>
        <select value={value} onChange={(e) => onChange(e.target.value)} required className={FIELD}>
          <option value="">-- Choose the head --</option>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((c) => (
                <option key={c._id} value={c._id} disabled={c._id === exclude}>
                  {c.name}{c.propertyId?.name ? ` (${c.propertyId.name})` : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <p className="mt-1.5 text-[11px] text-slate-400">{hint}</p>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/** General voucher: takes an amount from one head and puts it to another. No bank balance changes. */
export function GvForm({ categories, properties, uploadReceipt, renderReceipt, onSaved, onClose }) {
  const [form, setForm] = useState({ transactionDate: today(), amount: '', from: '', to: '', place: '', narration: '', reference: '' });
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value?.target ? value.target.value : value }));

  const groups = useMemo(() => groupHeads(categories), [categories]);
  const headOf = (id) => categories.find((c) => c._id === id);
  const from = headOf(form.from);
  const to = headOf(form.to);
  const amount = Number(form.amount) || 0;
  const isRent = [from, to].some((c) => c && (c.isRentalHead || /^\s*rent\s*$/i.test(c.name)));
  const effect = (head, isFrom) => {
    const kind = kindOf(head);
    if (!kind) return `${formatGBP(amount)} is ${isFrom ? 'taken from' : 'put to'} ${head.name}`;
    const goesUp = (kind === 'income') === isFrom;
    return `${head.name} ${kind} goes ${goesUp ? 'up' : 'down'} by ${formatGBP(amount)}`;
  };

  const save = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const [propertyId, unitId] = form.place.split(':');
      const receipt = await uploadReceipt(file);
      const res = await ledgerAPI.recordGv({
        transactionDate: form.transactionDate, amount, fromCategoryId: form.from, toCategoryId: form.to,
        propertyId: propertyId || null, unitId: unitId || null, narration: form.narration, reference: form.reference, ...receipt,
      });
      await onSaved(res.message);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'The GV could not be saved.');
      setSaving(false);
    }
  };

  return (
    <ModalPortal onClose={onClose} closeOnBackdrop={false}>
      <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto custom-scrollbar bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-7 shadow-sm">
        <div className="flex items-start justify-between gap-3 pb-4 mb-5 border-b border-slate-800">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-white">GV (General Voucher)</h2>
            <p className="text-xs text-slate-400">
              Take an amount from one head and put it to another. The bank balance does not change.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close GV form" className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={save} className="space-y-4">
          {error && <p role="alert" className="p-3 rounded-xl bg-rose-950/30 border border-rose-800/50 text-rose-300 text-xs font-semibold">{error}</p>}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="block">
              <span className={LABEL}>GV Date <span className="text-rose-400">*</span></span>
              <input type="date" value={form.transactionDate} onChange={set('transactionDate')} required className={FIELD} />
            </label>
            <label className="block">
              <span className={LABEL}>Amount (£) <span className="text-rose-400">*</span></span>
              <input type="number" step="0.01" min="0.01" placeholder="e.g. 30.00" value={form.amount} onChange={set('amount')} required className={`${FIELD} font-bold font-mono`} />
            </label>
            <label className="block">
              <span className={LABEL}>Property / Unit {isRent && <span className="text-rose-400">*</span>}</span>
              <select value={form.place} onChange={set('place')} required={isRent} className={FIELD}>
                <option value="">{isRent ? '-- Choose the property --' : '-- No property (general) --'}</option>
                {properties.map((p) => (p.units?.length > 1 ? (
                  <optgroup key={p._id} label={p.name}>
                    {!isRent && <option value={`${p._id}:`}>{p.name} (whole building)</option>}
                    {p.units.map((u) => <option key={u._id} value={`${p._id}:${u._id}`}>{u.unitName}</option>)}
                  </optgroup>
                ) : (
                  <option key={p._id} value={`${p._id}:${p.units?.[0]?._id || ''}`}>{p.name}</option>
                )))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] gap-3 items-center">
            <HeadSelect label="Taken From" hint="For example Rent, when the agent kept part of the rent." groups={groups} value={form.from} exclude={form.to} onChange={set('from')} />
            <ArrowRight className="w-5 h-5 text-slate-400 mx-auto rotate-90 lg:rotate-0" aria-hidden="true" />
            <HeadSelect label="Put To" hint="For example Repairs, when the agent spent it on a repair." groups={groups} value={form.to} exclude={form.from} onChange={set('to')} />
          </div>

          {from && to && amount > 0 && (
            <p className="p-3 rounded-xl bg-violet-500/10 border border-violet-500/30 text-xs font-semibold text-slate-200">
              {effect(from, true)}. {effect(to, false)}. The bank balance stays the same.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block sm:col-span-2">
              <span className={LABEL}>Details <span className="text-rose-400">*</span></span>
              <input type="text" placeholder="e.g. Boiler repair paid by the agent from the rent" value={form.narration} onChange={set('narration')} required className={FIELD} />
            </label>
            <label className="block">
              <span className={LABEL}>Reference</span>
              <input type="text" placeholder="e.g. invoice number" value={form.reference} onChange={set('reference')} className={FIELD} />
            </label>
            {renderReceipt(file, setFile)}
          </div>

          <div className="flex justify-end pt-3 border-t border-slate-800">
            <button type="submit" disabled={saving} className="px-6 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 !text-white font-bold text-sm shadow-md transition disabled:opacity-50 cursor-pointer">
              {saving ? 'Saving...' : 'Save GV'}
            </button>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

export default GvForm;
