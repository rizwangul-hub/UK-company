import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { MENU_COLUMNS, searchOptions } from '../utils/ledgerOptions.js';

const Dot = ({ on }) => (
  <span
    aria-hidden="true"
    className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600 ring-2 ring-inset ring-white dark:border-indigo-400 dark:bg-indigo-400 dark:ring-slate-900' : 'border-slate-500 dark:border-slate-400'}`}
  />
);

/** Every ledger and report, listed under its subject. notes: a figure to show after an item, by its id. */
export function LedgerMenu({ value, onChange, notes = {} }) {
  const [menuQuery, setMenuQuery] = useState('');
  const q = menuQuery.trim().toLowerCase();
  const matches = MENU_COLUMNS.flat().flatMap((g) => g.items).filter((item) =>
    !q || item.label.toLowerCase().includes(q)
  );

  return (
    <nav aria-label="Choose a ledger" className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="relative w-full sm:w-96">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={menuQuery}
            onChange={(e) => setMenuQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q && matches.length > 0) {
                e.preventDefault();
                onChange(matches[0].id);
              }
            }}
            placeholder="Search any ledger or report (e.g. Mortgages, Balance Sheet, All Ledger)..."
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-8 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          {menuQuery && (
            <button
              type="button"
              onClick={() => setMenuQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
              aria-label="Clear menu search"
            >
              <X size={14} />
            </button>
          )}
        </div>
        {q && (
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            {matches.length} {matches.length === 1 ? 'option' : 'options'} found — click to open
          </span>
        )}
      </div>

      {q && matches.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
          No ledger or report matched &ldquo;{menuQuery.trim()}&rdquo;.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-6">
          {MENU_COLUMNS.map((column) => {
            const visibleGroups = column
              .map((group) => ({
                ...group,
                items: q ? group.items.filter((item) => item.label.toLowerCase().includes(q) || group.title.toLowerCase().includes(q)) : group.items,
              }))
              .filter((group) => group.items.length > 0);
            if (!visibleGroups.length) return null;
            return (
              <div key={column[0].title} className="space-y-6">
                {visibleGroups.map((group) => (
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
                              <span>{item.label}{notes[item.id] ? ` (${notes[item.id]})` : ''}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </nav>
  );
}

const PICKER_LABEL = 'block font-bold text-slate-700 dark:text-slate-300 mb-1.5';
const PICKER_BUTTON = 'w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-slate-900 dark:text-white';

/** A dropdown with a search box at the top of its list. */
export function LedgerPicker({ label, noun, options, selectedKey, loading, onPick, labelClass = PICKER_LABEL, buttonClass = PICKER_BUTTON }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0); // the line the arrow keys are on
  const boxRef = useRef(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const panelRef = useRef(null);
  const labelId = useId();
  const shown = searchOptions(options, text);
  const chosen = options.find((option) => option.key === selectedKey);

  const show = () => {
    setText('');
    setActive(Math.max(0, options.findIndex((option) => option.key === selectedKey)));
    setOpen(true);
  };
  const pick = (option) => {
    setOpen(false);
    buttonRef.current?.focus();
    onPick(option);
  };

  useEffect(() => {
    if (!open) return undefined;
    const closeOutside = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  // Inside a scrolling window the whole list should come into view.
  useEffect(() => {
    if (open) panelRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  useEffect(() => {
    if (open) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation(); // closes the list, not the window it is in
      setOpen(false);
      buttonRef.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.min(shown.length - 1, Math.max(0, active + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault(); // the search box sits inside the filter form
      if (shown[active]) pick(shown[active]);
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={boxRef} className="relative">
      <span id={labelId} className={labelClass}>{label}</span>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${labelId}-value`}
        onClick={() => (open ? setOpen(false) : show())}
        className={`${buttonClass} flex items-center justify-between gap-2 text-left cursor-pointer`}
      >
        <span id={`${labelId}-value`} className="truncate">
          <strong>{chosen?.name || (loading ? 'Loading...' : `Choose a ${noun}`)}</strong>
          {chosen?.detail && <span className="text-slate-600 dark:text-slate-400"> ({chosen.detail})</span>}
        </span>
        <ChevronDown size={14} className="shrink-0" />
      </button>

      {open && (
        <div ref={panelRef} className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 shadow-xl">
          <div className="relative border-b border-slate-200 dark:border-slate-700 p-2">
            <Search size={14} className="pointer-events-none absolute left-4.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls="ledger-options"
              aria-activedescendant={shown[active] ? `ledger-option-${active}` : undefined}
              value={text}
              onChange={(e) => { setText(e.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
              placeholder={`Search for a ${noun}`}
              aria-label={`Search for a ${noun}`}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 !pl-8 pr-3 py-2 text-slate-900 dark:text-white focus:outline-none focus:border-teal-700 dark:focus:border-teal-400"
            />
          </div>
          <ul ref={listRef} id="ledger-options" role="listbox" aria-labelledby={labelId} className="max-h-72 overflow-y-auto py-1 text-[13px]">
            {shown.map((option, i) => (
              <li
                key={option.key}
                id={`ledger-option-${i}`}
                role="option"
                aria-selected={option.key === selectedKey}
                onClick={() => pick(option)}
                onPointerMove={() => { if (i !== active) setActive(i); }}
                title={option.parent ? `${option.name}, in ${option.parent}` : undefined}
                className={`truncate py-1.5 pr-3 cursor-pointer text-slate-900 dark:text-white ${option.parent && !text.trim() ? 'pl-8' : 'pl-3.5'} ${option.key === selectedKey ? 'font-bold' : 'font-medium'} ${i === active ? 'bg-teal-100 dark:bg-teal-900' : ''}`}
              >
                {option.name}
                {option.detail && <span className="font-normal text-slate-600 dark:text-slate-300"> ({option.detail})</span>}
              </li>
            ))}
          </ul>
          {!shown.length && <p role="status" className="px-3.5 pb-3 pt-1 text-[13px] text-slate-600 dark:text-slate-300">{loading ? 'Loading...' : 'Nothing found.'}</p>}
        </div>
      )}
    </div>
  );
}
