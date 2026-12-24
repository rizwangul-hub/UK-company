import Category from '../models/Category.js';
import RentPayment from '../models/RentPayment.js';
import Unit from '../models/Unit.js';
import { round2 } from './ledgerService.js';

/**
 * Debit / credit sides for every ledger that is not a bank or cash account:
 * money received is a credit, money paid out is a debit.
 */
export const ledgerSides = (amount, isReceived) => ({
  debit: isReceived ? 0 : round2(amount),
  credit: isReceived ? round2(amount) : 0,
});

/**
 * Entries of one unit. When it is the property's only unit, entries saved against
 * the property without a unit belong to it too, so they are not left out.
 */
export const unitTransactionCondition = async (companyId, unit) => {
  const propertyId = unit.propertyId?._id || unit.propertyId;
  const unitCount = propertyId ? await Unit.countDocuments({ companyId, propertyId, isActive: true }) : 0;
  return unitCount === 1
    ? { $or: [{ unitId: unit._id }, { propertyId, unitId: null }] }
    : { unitId: unit._id };
};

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
      { subHead: /^\s*rent\s*$/i },
    ],
  };
};
