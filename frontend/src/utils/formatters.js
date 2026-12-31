/**
 * UK Currency & Date Formatting Utilities
 * PIXX Technologies UK Property Finance System
 */

export const formatGBP = (val, showZeroAsDash = false) => {
  if (val === undefined || val === null || isNaN(val) || val === '') {
    return showZeroAsDash ? '-' : '£0.00';
  }
  const num = Number(val);
  if (num === 0 && showZeroAsDash) return '-';
  const isNeg = num < 0;
  const formatted = new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(num));

  return isNeg ? `(${formatted})` : formatted;
};

/** A property value. The server sends null when no real value has been entered. */
export const formatValue = (value) => (value === null || value === undefined ? 'Not valued' : formatGBP(value));

/** The two entries of a JV (journal voucher; the first ones were numbered UK-GV) share this number and have no bank account. */
export const isGvNumber = (voucherNo) => /^UK-(JV|GV)-/.test(voucherNo || '');

export const formatUKDate = (dateVal) => {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
};

export const formatUKDateTime = (dateVal) => {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const formatMonthLabel = (monthStr) => {
  if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) return monthStr || '';
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

export const getCurrentMonth = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};
