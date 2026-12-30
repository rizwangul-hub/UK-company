import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { LEDGER_GROUPS, searchOptions } from '../utils/ledgerOptions.js';

const Dot = ({ on }) => (
  <span
    aria-hidden="true"
    className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600 ring-2 ring-inset ring-white dark:border-indigo-400 dark:bg-indigo-400 dark:ring-slate-900' : 'border-slate-500 dark:border-slate-400'}`}
  />
);

/** Every ledger, listed under its subject. */
export function LedgerMenu({ value, onChange }) {
  return (
    <nav aria-label="Choose a ledger" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
      {LEDGER_GROUPS.map((group) => (
        <div key={group.title}>
          <h2 className="pb-2.5 mb-1.5 border-b border-dashed border-slate-300 dark:border-slate-700 text-lg font-semibold text-slate-900 dark:text-white">{group.title}</h2>
          <ul>
            {group.items.map((item) => {
              const on = item.id === value;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={on ? 'true' : undefined}
                    onClick={() => onChange(item.id)}
                    className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm font-semibold cursor-pointer ${on
                      ? 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200'
                      : 'text-sky-700 hover:bg-slate-100 dark:text-sky-300 dark:hover:bg-slate-800'}`}
                  >
                    <Dot on={on} />
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Shows what is chosen. When open, a search box with the full list under it. */
export function LedgerPicker({ label, noun, options, selectedKey, loading, open, onOpenChange, onPick }) {
  const [text, setText] = useState('');
  const boxRef = useRef(null);
  const searchRef = useRef(null);
  const shown = searchOptions(options, text);
  const chosen = options.find((option) => option.key === selectedKey);
  const close = () => { setText(''); onOpenChange(false); };
  const pick = (option) => { onPick(option); close(); };

  // Bring the list into view. On a phone the search box is not focused, as the keyboard would cover the list.
  useEffect(() => {
    if (!open) return;
    boxRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (window.matchMedia('(pointer: fine)').matches) searchRef.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div ref={boxRef} className="text-sm scroll-mt-24">
      <span className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">{label}</span>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => (open ? close() : onOpenChange(true))}
        className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-left cursor-pointer"
      >
        <span className="min-w-0">
          <strong className="text-slate-900 dark:text-white">{chosen?.name || (loading ? 'Loading...' : `Choose a ${noun}`)}</strong>
          {chosen?.detail && <span className="ml-2 text-xs text-slate-600 dark:text-slate-400">{chosen.detail}</span>}
        </span>
        <ChevronDown size={16} className={`shrink-0 text-slate-500 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="mt-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                ref={searchRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') close();
                  if (e.key === 'Enter' && text.trim() && shown.length) pick(shown[0]);
                }}
                placeholder={`Search for a ${noun}`}
                aria-label={`Search for a ${noun}`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 !pl-9 pr-3 py-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <button type="button" onClick={close} aria-label="Close the list" className="rounded-lg p-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
              <X size={16} />
            </button>
          </div>
          <p role="status" className="px-1 pt-2 text-xs text-slate-600 dark:text-slate-400">
            {loading && !options.length ? 'Loading...' : text.trim() ? `${shown.length} of ${options.length} found` : `${options.length} in the list`}
          </p>
          <ul className="mt-2 grid max-h-96 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((option) => (
              <li key={option.key}>
                <button
                  type="button"
                  aria-current={option.key === selectedKey ? 'true' : undefined}
                  onClick={() => pick(option)}
                  className={`h-full w-full rounded-lg px-3 py-2 text-left cursor-pointer ${option.key === selectedKey
                    ? 'bg-indigo-50 dark:bg-indigo-950/50'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                >
                  <span className="block font-semibold text-slate-900 dark:text-white">{option.name}</span>
                  {option.detail && <span className="block text-xs text-slate-600 dark:text-slate-400">{option.detail}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
