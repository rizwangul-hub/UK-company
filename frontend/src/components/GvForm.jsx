import React, { useMemo, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { LedgerPicker } from './LedgerPicker.jsx';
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

/** The heads as search list lines, each with its main head after it. */
const headOptions = (categories) => groupHeads(categories).flatMap((group) => group.options.map((c) => ({
  key: c._id,
  name: c.name,
  detail: [group.label !== 'Other heads' && group.label, c.propertyId?.name].filter(Boolean).join(' · '),
})));

/** The properties as search list lines, with the units under a building that has several. */
const placeOptions = (properties, isRent) => [
  ...(isRent ? [] : [{ key: '', name: 'No property', detail: 'general' }]),
  ...properties.flatMap((p) => (p.units?.length > 1 ? [
    ...(isRent ? [] : [{ key: `${p._id}:`, name: p.name, detail: 'whole building' }]),
    ...p.units.map((u) => ({ key: `${p._id}:${u._id}`, name: u.unitName, detail: isRent ? p.name : '', parent: p.name })),
  ] : [{ key: `${p._id}:${p.units?.[0]?._id || ''}`, name: p.name, detail: '' }])),
];

const Required = () => <span className="text-rose-400">*</span>;

const today = () => new Date().toISOString().slice(0, 10);

/** Journal voucher: takes an amount from one head and puts it to another. No bank balance changes. */
export function GvForm({ categories, properties, uploadReceipt, renderReceipt, onSaved, onClose }) {
  const [form, setForm] = useState({ transactionDate: today(), amount: '', from: '', to: '', place: '', narration: '', reference: '' });
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (value) => {
    setError('');
    setForm((f) => ({ ...f, [key]: value?.target ? value.target.value : value }));
  };

  const heads = useMemo(() => headOptions(categories), [categories]);
  const headOf = (id) => categories.find((c) => c._id === id);
  const from = headOf(form.from);
  const to = headOf(form.to);
  const amount = Number(form.amount) || 0;
  const isRent = [from, to].some((c) => c && (c.isRentalHead || /^\s*rent\s*$/i.test(c.name)));
  const places = placeOptions(properties, isRent);
  const effect = (head, isFrom) => {
    const kind = kindOf(head);
    if (!kind) return `${formatGBP(amount)} is ${isFrom ? 'taken from' : 'put to'} ${head.name}`;
    const goesUp = (kind === 'income') === isFrom;
    return `${head.name} ${kind} goes ${goesUp ? 'up' : 'down'} by ${formatGBP(amount)}`;
  };

  const save = async (e) => {
    e.preventDefault();
    if (saving) return;
    const missing = !from ? 'Choose the Credit head.'
      : !to ? 'Choose the Debit head.'
        : !places.some((p) => p.key === form.place) ? 'Choose the property or unit, so the rent goes into the right tenant\'s ledger.' : '';
    if (missing) {
      setError(missing);
      return;
    }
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
      setError(err.response?.data?.message || err.message || 'The JV could not be saved.');
      setSaving(false);
    }
  };

  return (
    <ModalPortal onClose={onClose} closeOnBackdrop={false}>
      <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto custom-scrollbar bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-7 shadow-sm">
        <div className="flex items-start justify-between gap-3 pb-4 mb-5 border-b border-slate-800">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-white">JV (Journal Voucher)</h2>
            <p className="text-xs text-slate-400">
              Take an amount from one head and put it to another. The bank balance does not change.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close JV form" className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={save} className="space-y-4">
          {error && <p role="alert" className="p-3 rounded-xl bg-rose-950/30 border border-rose-800/50 text-rose-300 text-xs font-semibold">{error}</p>}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="block">
              <span className={LABEL}>JV Date <span className="text-rose-400">*</span></span>
              <input type="date" value={form.transactionDate} onChange={set('transactionDate')} required className={FIELD} />
            </label>
            <label className="block">
              <span className={LABEL}>Amount (£) <span className="text-rose-400">*</span></span>
              <input type="number" step="0.01" min="0.01" placeholder="e.g. 30.00" value={form.amount} onChange={set('amount')} required className={`${FIELD} font-bold font-mono`} />
            </label>
            <LedgerPicker
              label={<>Property / Unit {isRent && <Required />}</>}
              labelClass={LABEL}
              buttonClass={FIELD}
              noun="property"
              options={places}
              selectedKey={form.place}
              onPick={(option) => set('place')(option.key)}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] gap-3 items-center">
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <LedgerPicker
                label={<>Credit <Required /></>}
                labelClass={LABEL}
                buttonClass={FIELD}
                noun="head"
                options={heads.filter((h) => h.key !== form.to)}
                selectedKey={form.from}
                onPick={(option) => set('from')(option.key)}
              />
              <p className="mt-1.5 text-[11px] text-slate-400">For example Rent, when the agent kept part of the rent.</p>
            </div>
            <ArrowRight className="w-5 h-5 text-slate-400 mx-auto rotate-90 lg:rotate-0" aria-hidden="true" />
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <LedgerPicker
                label={<>Debit <Required /></>}
                labelClass={LABEL}
                buttonClass={FIELD}
                noun="head"
                options={heads.filter((h) => h.key !== form.from)}
                selectedKey={form.to}
                onPick={(option) => set('to')(option.key)}
              />
              <p className="mt-1.5 text-[11px] text-slate-400">For example Repairs, when the agent spent it on a repair.</p>
            </div>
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
              {saving ? 'Saving...' : 'Save JV'}
            </button>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

export default GvForm;
