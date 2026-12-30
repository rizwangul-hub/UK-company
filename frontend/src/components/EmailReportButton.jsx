import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, Mail } from 'lucide-react';
import { emailInstead } from '../services/api.js';

const side = 'inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 !text-white font-semibold py-2 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * Emails the report on screen to the office. The button sends the first format, the arrow shows the others.
 * formats: [['PDF', download], ['Excel', download]] where download is one of the download functions in api.js.
 */
export default function EmailReportButton({ formats, disabled, up = false }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState(null);
  const boxRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.key === 'Escape' || (e.type === 'pointerdown' && !boxRef.current?.contains(e.target))) setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  useEffect(() => {
    if (!note?.ok) return undefined;
    const timer = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(timer);
  }, [note]);

  const send = async (download) => {
    setOpen(false);
    setNote(null);
    setSending(true);
    try {
      const res = await emailInstead(download);
      setNote({ ok: true, text: `Sent to ${res.data.sentTo}` });
    } catch (err) {
      setNote({ ok: false, text: err.message || 'The email could not be sent.' });
    } finally {
      setSending(false);
    }
  };

  const [[firstLabel, firstDownload]] = formats;
  const place = up ? 'bottom-full mb-1' : 'top-full mt-1';

  return (
    <div ref={boxRef} className="relative inline-flex print:hidden">
      <button type="button" disabled={disabled || sending} onClick={() => send(firstDownload)} className={`${side} px-3.5 ${formats.length > 1 ? 'rounded-l-lg' : 'rounded-lg'}`}>
        {sending ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />} {sending ? 'Sending...' : `Email ${firstLabel}`}
      </button>
      {formats.length > 1 && (
        <button type="button" disabled={disabled || sending} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label="More email formats" className={`${side} rounded-r-lg border-l border-white/40 px-2`}>
          <ChevronDown size={14} className={up ? 'rotate-180' : ''} />
        </button>
      )}
      {open && (
        <div role="menu" className={`absolute right-0 ${place} z-40 min-w-36 overflow-hidden rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 shadow-xl`}>
          {formats.map(([label, download]) => (
            <button key={label} type="button" role="menuitem" onClick={() => send(download)} className="block w-full px-3.5 py-2 text-left font-medium text-slate-900 dark:text-white hover:bg-teal-100 dark:hover:bg-teal-900 cursor-pointer">Email {label}</button>
          ))}
        </div>
      )}
      {note && (
        <p
          role={note.ok ? 'status' : 'alert'}
          onClick={() => setNote(null)}
          className={`absolute right-0 ${place} z-40 w-max max-w-72 max-sm:fixed max-sm:inset-x-4 max-sm:top-auto max-sm:bottom-24 max-sm:w-auto max-sm:max-w-none break-words rounded-lg border px-3 py-2 text-sm font-medium shadow-lg cursor-pointer ${note.ok ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900'}`}
        >
          {note.text}
        </p>
      )}
    </div>
  );
}
