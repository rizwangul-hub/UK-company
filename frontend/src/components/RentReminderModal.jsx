import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Mail, X } from 'lucide-react';
import ModalPortal from './ModalPortal.jsx';
import { rentAPI } from '../services/api.js';
import { formatGBP, formatUKDate } from '../utils/formatters.js';

/** Shows who will be asked for the outstanding rent and how much, and sends the email when confirmed. */
export default function RentReminderModal({ place, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState('');
  const [sent, setSent] = useState({}); // lease id -> what happened
  const [sampled, setSampled] = useState({}); // lease id -> where its sample went

  useEffect(() => {
    let open = true;
    rentAPI.getOutstandingReminder({ propertyId: place.propertyId, unitId: place.unitId || undefined })
      .then((res) => { if (open) setData(res.data); })
      .catch((err) => { if (open) setError(err.response?.data?.message || err.message || 'The reminder could not be opened.'); });
    return () => { open = false; };
  }, [place]);

  const send = async (item, sample = false) => {
    setSending(item.leaseId + (sample ? ':sample' : ''));
    setError('');
    try {
      const res = await rentAPI.sendOutstandingReminder({ leaseId: item.leaseId, amount: item.amount, sample });
      (sample ? setSampled : setSent)((all) => ({ ...all, [item.leaseId]: res.data }));
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'The email could not be sent.');
    } finally {
      setSending('');
    }
  };

  return (
    <ModalPortal onClose={sending ? undefined : onClose}>
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 p-5 space-y-4 text-sm text-slate-800 dark:text-slate-200">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Rent reminder: {place.name}</h2>
          <button type="button" onClick={onClose} disabled={Boolean(sending)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"><X size={18} /></button>
        </div>

        {error && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-rose-900 dark:text-rose-200 break-words">{error}</p>}
        {!data && !error && <p className="flex items-center gap-2 py-6"><Loader2 size={16} className="animate-spin" /> Checking what is owed now...</p>}
        {data?.items.length === 0 && <p>Nothing is outstanding here today, so there is nothing to send.</p>}

        {data?.items.map((item) => {
          const { type, name, email, problem } = item.recipient;
          const done = sent[item.leaseId];
          return (
            <section key={item.leaseId} className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt>Tenant</dt><dd className="font-semibold">{item.tenantName}</dd>
                <dt>Email goes to</dt>
                <dd className="font-semibold break-words">{email ? `${type === 'AGENT' ? 'Agent' : 'Tenant'}: ${name} (${email})` : problem}</dd>
                <dt>Outstanding today</dt><dd className="text-base font-bold">{formatGBP(item.amount)}</dd>
                {item.lines.map((line) => <React.Fragment key={line.label}><dt className="pl-3 text-xs">{line.label}</dt><dd className="text-xs">{formatGBP(line.amount)}</dd></React.Fragment>)}
                {item.lastSent && !done && <><dt>Last reminder</dt><dd>{formatUKDate(item.lastSent.at)}, {item.lastSent.to}</dd></>}
              </dl>
              <p className="text-xs">The statement of account of this tenancy goes with the email as a PDF.</p>
              {done ? (
                <p role="status" className="flex items-start gap-2 font-semibold text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
                  <span className="break-words min-w-0">Sent to {done.sentTo}. {done.officeAlertSent ? `An alert was sent to ${done.replyTo}.` : `But the alert to ${done.replyTo} could not be sent.`}</span>
                </p>
              ) : email ? (
                <button type="button" onClick={() => send(item)} disabled={Boolean(sending)} className="inline-flex items-center gap-2 rounded-lg bg-teal-700 hover:bg-teal-800 !text-white px-4 py-2 font-semibold cursor-pointer disabled:opacity-50">
                  {sending === item.leaseId ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />} {sending === item.leaseId ? 'Sending...' : 'Send email'}
                </button>
              ) : <p className="text-rose-800 dark:text-rose-300">Add the email address first, then send the reminder.</p>}
              {!done && (
                <button type="button" onClick={() => send(item, true)} disabled={Boolean(sending)} className="ml-2 inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-600 px-4 py-2 font-semibold cursor-pointer disabled:opacity-50">
                  {sending === `${item.leaseId}:sample` && <Loader2 size={15} className="animate-spin" />} Send a sample to the office
                </button>
              )}
              {sampled[item.leaseId] && <p role="status" className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 break-words">Sample sent to {sampled[item.leaseId].sentTo} only. {type === 'AGENT' ? 'The agent' : 'The tenant'} was not emailed.</p>}
            </section>
          );
        })}
        {data?.items.length > 0 && <p className="text-xs">An alert also goes to {data.replyTo}, and any reply comes to the same address.</p>}
      </div>
    </ModalPortal>
  );
}
