import mongoose from 'mongoose';
import { VALID_COMPANY_IDS } from '../config/companies.js';

export const CASH_FLOW_TYPES = ['Rent', 'Other income', 'Mortgage', 'Loan', 'Bill', 'Tax', 'Card', 'Other payment'];
const DATE = { type: String, default: '', match: [/^(\d{4}-\d{2}-\d{2})?$/, 'Dates must look like 2027-01-31.'] };

/**
 * One payment or rent the company expects, for the cash flow forecast.
 * It is a plan only: it never touches the ledger or a bank balance.
 */
const cashFlowItemSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, enum: VALID_COMPANY_IDS, index: true },
    name: { type: String, required: [true, 'Name is required.'], trim: true, maxlength: 150 },
    direction: { type: String, required: true, enum: ['IN', 'OUT'] },
    type: { type: String, required: true, enum: CASH_FLOW_TYPES },
    // A flexible payment can wait, so it never makes a day "short".
    isFlexible: { type: Boolean, default: false },
    amount: { type: Number, required: true, min: [0.01, 'Amount must be more than £0.'], max: 100000000 },
    frequency: { type: String, enum: ['MONTHLY', 'QUARTERLY', 'ONCE'], default: 'MONTHLY' },
    day: { type: Number, default: 1, min: [1, 'The day must be from 1 to 31.'], max: [31, 'The day must be from 1 to 31.'] }, // 31 = the last day of every month
    from: DATE, // first date it counts from; the date itself for a one-off
    until: DATE,
    nonWorkingDay: { type: String, enum: ['NEXT', 'PREVIOUS'], default: 'NEXT' },
    isIncluded: { type: Boolean, default: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', default: null },
    unitId: { type: mongoose.Schema.Types.ObjectId, ref: 'Unit', default: null },
    payee: { type: String, trim: true, default: '', maxlength: 150 },
    note: { type: String, trim: true, default: '', maxlength: 500 },
    // One month that differs: `date` is the normal date it replaces.
    changes: [{ _id: false, date: { ...DATE, required: true }, newDate: DATE, newAmount: { type: Number, default: null, min: 0 } }],
  },
  { timestamps: true }
);

export const CashFlowItem = mongoose.model('CashFlowItem', cashFlowItemSchema);
export default CashFlowItem;
