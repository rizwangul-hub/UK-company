import React, { useState } from 'react';
import { Edit3, Trash2 } from 'lucide-react';
import { ledgerAPI } from '../services/api.js';
import EditTransactionModal from './EditTransactionModal.jsx';
import DeleteConfirmModal from './DeleteConfirmModal.jsx';

const ACTIONS = [
  ['edit', 'Edit', Edit3, 'hover:bg-amber-600'],
  ['delete', 'Delete', Trash2, 'hover:bg-rose-600'],
];

/** Edit and delete for one bank entry, opened with the whole entry even where a ledger shows only a part of it. */
export function EntryActions({ transactionId, voucherNo, onChanged }) {
  const [open, setOpen] = useState(null); // { action, transaction }
  const [busy, setBusy] = useState(false);
  if (!transactionId) return null;

  const start = async (action) => {
    setBusy(true);
    try {
      const res = await ledgerAPI.getTransactionById(transactionId, { forceRefresh: true });
      setOpen({ action, transaction: res.data });
    } catch (err) {
      alert(err.response?.data?.message || err.message || 'The entry could not be opened.');
    } finally {
      setBusy(false);
    }
  };
  const Modal = open?.action === 'edit' ? EditTransactionModal : DeleteConfirmModal;

  return (
    <span className="inline-flex items-center gap-1.5">
      {ACTIONS.map(([action, label, Icon, color]) => (
        <button
          key={action} type="button" disabled={busy} onClick={() => start(action)}
          title={label} aria-label={`${label} ${voucherNo}`}
          className={`p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 ${color} hover:text-white text-slate-600 dark:text-slate-300 transition cursor-pointer disabled:opacity-50`}
        >
          <Icon size={13} />
        </button>
      ))}
      {open && <Modal isOpen transaction={open.transaction} onClose={() => setOpen(null)} onSuccess={onChanged} />}
    </span>
  );
}

export default EntryActions;
