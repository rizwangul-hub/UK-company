import React, { useEffect, useState } from 'react';
import { BellRing, BellOff, Loader2, AlertTriangle, CheckCircle2, Eye } from 'lucide-react';
import { complianceAPI } from '../services/api.js';
import { formatUKDate } from '../utils/formatters.js';

/**
 * Master on/off button for all automatic emails:
 *  - rent due notices to the agent, or to the tenant when we manage it (due date reached, rent not paid)
 *  - document / certificate / tenancy expiry alerts to the agent
 * The system stays OFF until "Start alert system" is pressed.
 */
export default function AlertSystemControl({ onChange }) {
  const [status, setStatus] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });

  const load = async () => {
    setLoading(true);
    try {
      const [s, p] = await Promise.all([complianceAPI.getAlertSystem(), complianceAPI.previewAlertSystem()]);
      if (s?.success) setStatus(s.data);
      if (p?.success) setPreview(p.data);
    } catch (err) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Could not load the alert system status.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const docCount = preview?.documents?.wouldSend || 0;
  const rentCount = preview?.rent?.wouldSend || 0;

  const handleStart = async () => {
    const ok = window.confirm(
      `Start the email alert system?\n\n` +
        `Right now this will send:\n` +
        (status?.rentEnvKillSwitch
          ? `• Rent due emails: blocked by the server setting AUTO_RENT_DUE_EMAIL_ENABLED=false\n`
          : `• ${rentCount} rent due email(s) to agents and tenants\n`) +
        `• ${docCount} document expiry alert(s) to ${status?.recipientEmail || 'the alert email address'}\n\n` +
        `After that it keeps checking automatically every 12 hours.`
    );
    if (!ok) return;
    setBusy(true);
    setMessage({ type: '', text: '' });
    try {
      const res = await complianceAPI.startAlertSystem();
      const run = res?.data?.firstRun;
      setMessage({
        type: 'success',
        text: `Alert system started. Sent ${run?.rent?.emailsSent || 0} rent email(s) and ${run?.documents?.emailsSent || 0} document alert(s).` +
          ((run?.rent?.failedCount || 0) + (run?.documents?.failedCount || 0) > 0 ? ' Some emails failed: check the email history below.' : ''),
      });
      await load();
      onChange?.();
    } catch (err) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Failed to start the alert system.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!window.confirm('Stop all automatic rent and document emails?')) return;
    setBusy(true);
    setMessage({ type: '', text: '' });
    try {
      await complianceAPI.stopAlertSystem();
      setMessage({ type: 'success', text: 'Alert system stopped. No automatic emails will be sent.' });
      await load();
      onChange?.();
    } catch (err) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Failed to stop the alert system.' });
    } finally {
      setBusy(false);
    }
  };

  const active = Boolean(status?.active);
  const blockers = [];
  if (status && !status.recipientEmail) blockers.push('Add the agent alert email address below, then save.');
  if (status && !status.smtpConfigured) blockers.push('Email sending (SMTP) is not configured on the server.');

  return (
    <div className={`rounded-2xl border p-5 sm:p-6 space-y-4 ${active ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-slate-800 bg-slate-900'}`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className={`p-2.5 rounded-xl border shrink-0 ${active ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-slate-800 text-slate-400 border-slate-700'}`}>
            {active ? <BellRing className="w-5 h-5" /> : <BellOff className="w-5 h-5" />}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-white">Email alert system</h2>
              <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${active ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                {loading ? 'Checking…' : active ? 'ON' : 'OFF'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              One switch for all automatic emails: rent due notices when rent is due and unpaid (to the agent if one manages the property, otherwise to the tenant) with an alert to Fahad Rasheed each time, and expiry alerts to the agent when a tenant or property document needs renewing.
            </p>
            {active && status?.activatedAt && (
              <p className="text-[11px] text-emerald-400 mt-1">
                Started {formatUKDate(status.activatedAt)}{status.activatedBy ? ` by ${status.activatedBy}` : ''}
              </p>
            )}
          </div>
        </div>

        {active ? (
          <button
            type="button"
            onClick={handleStop}
            disabled={busy || loading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-bold transition cursor-pointer disabled:opacity-50 shrink-0"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellOff className="w-4 h-4" />}
            Stop alert system
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStart}
            disabled={busy || loading || blockers.length > 0}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50 shrink-0"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellRing className="w-4 h-4" />}
            Start alert system
          </button>
        )}
      </div>

      {!loading && preview && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800">
            <div className="flex items-center gap-1.5 font-bold text-slate-200">
              <Eye className="w-3.5 h-3.5 text-slate-400" />
              Rent due emails {active ? 'pending now' : 'if started now'}: {rentCount}
            </div>
            {preview.rent?.skippedNoEmail > 0 && (
              <div className="text-[11px] text-amber-300 mt-1">
                {preview.rent.skippedNoEmail} rent reminder(s) cannot be sent yet:
                {(preview.rent.skipped || []).map((s, i) => (
                  <div key={i}>{s.unitName || s.propertyName} · {s.tenantName} · {s.reason}</div>
                ))}
              </div>
            )}
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              {(preview.rent?.items || []).slice(0, 5).map((r, i) => (
                <li key={i}>{r.tenantName} · {r.propertyName} · £{Number(r.amountDue || 0).toFixed(2)} due {formatUKDate(r.dueDate)} → {r.recipientType === 'AGENT' ? `agent ${r.recipientName}` : 'tenant'} ({r.tenantEmail})</li>
              ))}
            </ul>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800">
            <div className="flex items-center gap-1.5 font-bold text-slate-200">
              <Eye className="w-3.5 h-3.5 text-slate-400" />
              Document alerts {active ? 'pending now' : 'if started now'}: {docCount}
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              {(preview.documents?.items || []).slice(0, 5).map((d, i) => (
                <li key={i}>
                  {d.title} · {d.property} · {d.daysRemaining < 0 ? `expired ${Math.abs(d.daysRemaining)} day(s) ago` : `${d.daysRemaining} day(s) left`}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {!active && status?.rentEnvKillSwitch && (
        <p className="flex items-start gap-2 text-[11px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          The server setting AUTO_RENT_DUE_EMAIL_ENABLED=false still blocks tenant rent emails. Change it to true in the backend .env on cPanel and restart the API, otherwise only document alerts will be sent.
        </p>
      )}
      {active && status?.rentEnvKillSwitch && (
        <p className="flex items-start gap-2 text-[11px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          Tenant rent emails are blocked by the server setting AUTO_RENT_DUE_EMAIL_ENABLED=false. Document alerts are running.
        </p>
      )}
      {!active && blockers.map((b) => (
        <p key={b} className="flex items-start gap-2 text-[11px] text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          {b}
        </p>
      ))}

      {message.text && (
        <p className={`flex items-start gap-2 text-xs ${message.type === 'error' ? 'text-rose-400' : 'text-emerald-400'}`}>
          {message.type === 'error' ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          {message.text}
        </p>
      )}
    </div>
  );
}
