import mongoose from 'mongoose';
import { VALID_COMPANY_IDS } from '../config/companies.js';

export const AGENT_EXPENSE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];

/** Cost paid by an agent. Only APPROVED expenses reduce what the agent owes that month. */
const agentExpenseSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, enum: VALID_COMPANY_IDS },
    agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
    billingMonth: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    date: { type: Date, required: true },
    category: { type: String, trim: true, default: 'Repairs', maxlength: 100 },
    description: { type: String, trim: true, default: '', maxlength: 1000 },
    amount: { type: Number, required: true, min: 0.01 },
    status: { type: String, enum: AGENT_EXPENSE_STATUSES, default: 'PENDING' },
    receiptUrl: { type: String, default: '' },
    receiptFilename: { type: String, default: '' },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

agentExpenseSchema.index({ companyId: 1, agentId: 1, billingMonth: 1 });
agentExpenseSchema.index({ companyId: 1, propertyId: 1, billingMonth: 1 });

export const AgentExpense = mongoose.model('AgentExpense', agentExpenseSchema);
export default AgentExpense;
