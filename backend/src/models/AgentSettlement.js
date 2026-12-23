import mongoose from 'mongoose';
import { VALID_COMPANY_IDS } from '../config/companies.js';

/**
 * What an agent owes for one property in one month, and what has been received.
 * Expenses, net, remaining and status are always calculated (agentService.summariseSettlement).
 * Tracking only: nothing here is posted to bank accounts or profit & loss.
 */
const agentSettlementSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, enum: VALID_COMPANY_IDS },
    agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', required: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
    billingMonth: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    dueDate: { type: Date, required: true },
    expectedAmount: { type: Number, required: true, min: 0 },
    payments: [
      {
        amount: { type: Number, required: true, min: 0.01 },
        date: { type: Date, required: true },
        method: { type: String, enum: ['BANK_TRANSFER', 'CASH', 'ONLINE', 'OTHER'], default: 'BANK_TRANSFER' },
        reference: { type: String, trim: true, default: '', maxlength: 200 },
      },
    ],
  },
  { timestamps: true }
);

// One settlement per property per month
agentSettlementSchema.index({ companyId: 1, propertyId: 1, billingMonth: 1 }, { unique: true });
agentSettlementSchema.index({ companyId: 1, agentId: 1, billingMonth: 1 });
agentSettlementSchema.index({ companyId: 1, billingMonth: 1 });

export const AgentSettlement = mongoose.model('AgentSettlement', agentSettlementSchema);
export default AgentSettlement;
