import Category from '../models/Category.js';
import RentPayment from '../models/RentPayment.js';
import RentSchedule from '../models/RentSchedule.js';
import { round2 } from './ledgerService.js';

/** Transactions that already belong to a rent receipt. */
export const rentReceiptTransactionIds = (companyId) =>
  RentPayment.distinct('transactionId', { companyId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } });

/**
 * Mongo condition matching rent income only: posted through a rent receipt, or
 * filed under a rental income head. (periodMonth cannot be used for this: it is
 * also stored on other income.)
 */
export const rentTransactionCondition = async (companyId) => {
  const [transactionIds, rentalCategoryIds] = await Promise.all([
    rentReceiptTransactionIds(companyId),
    Category.distinct('_id', { companyId, isRentalHead: true }),
  ]);
  return {
    $or: [
      { _id: { $in: transactionIds.filter(Boolean) } },
      { categoryId: { $in: rentalCategoryIds } },
      { subHeadId: { $in: rentalCategoryIds } },
      { subHead: /^rent$/i },
    ],
  };
};

/**
 * Tenant account: rent charged against rent received, with arrears from before
 * the period brought forward. Shared by the ledger screen and the PDF/Excel export.
 */
export const buildTenantLedger = async ({ companyId, tenantId, periodStart, periodEnd }) => {
  const [schedules, payments] = await Promise.all([
    RentSchedule.find({ companyId, tenantId })
      .populate('propertyId', 'name')
      .populate('unitId', 'unitName')
      .lean(),
    RentPayment.find({ companyId, tenantId, status: { $ne: 'VOID' }, isDeleted: { $ne: true } })
      .populate('propertyId', 'name')
      .populate('unitId', 'unitName')
      .populate('receivingAccountId', 'name')
      .lean(),
  ]);

  const rows = [
    ...schedules.map((s) => ({
      date: s.dueDate,
      billingMonth: s.billingMonth,
      voucherNo: `INV-${s.billingMonth}`,
      detail: `Rent Billing Invoice — ${s.billingMonth} (${[s.propertyId?.name || 'Property', s.unitId?.unitName].filter(Boolean).join(' ')})`,
      transactionType: 'RENT_DUE',
      categoryName: 'Rent Invoice',
      charged: round2(s.expectedAmount),
      received: 0,
      accountName: '-',
      propertyName: s.propertyId?.name || '-',
      unitName: s.unitId?.unitName || '-',
    })),
    ...payments.map((p) => ({
      date: p.paymentDate,
      billingMonth: p.billingMonth,
      voucherNo: p.receiptRef || `REC-${p._id.toString().slice(-4)}`,
      detail: p.notes || `Rent Payment Receipt — ${p.billingMonth}`,
      transactionType: 'RENT_PAID',
      categoryName: 'Rent Receipt',
      charged: 0,
      received: round2(p.amount),
      accountName: p.receivingAccountId?.name || 'Bank Account',
      propertyName: p.propertyId?.name || '-',
      unitName: p.unitId?.unitName || '-',
    })),
  ].sort((a, b) => new Date(a.date) - new Date(b.date));

  let balance = 0;
  let openingBalance = 0;
  let totalCharged = 0;
  let totalReceived = 0;
  const entries = [];
  for (const row of rows) {
    const date = new Date(row.date);
    if (periodEnd && date > periodEnd) break;
    balance = round2(balance + row.charged - row.received);
    if (periodStart && date < periodStart) {
      openingBalance = balance;
      continue;
    }
    totalCharged = round2(totalCharged + row.charged);
    totalReceived = round2(totalReceived + row.received);
    entries.push({ ...row, _id: `TENANT_ROW_${entries.length}`, runningBalance: balance });
  }

  return { entries, openingBalance, closingBalance: balance, totalCharged, totalReceived };
};
