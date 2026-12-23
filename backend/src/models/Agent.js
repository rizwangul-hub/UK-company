import mongoose from 'mongoose';
import { VALID_COMPANY_IDS } from '../config/companies.js';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Letting agent for one company.
 * Each linked property carries the monthly amount the agent owes the company.
 */
const agentSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: [true, 'Company ID is required'], enum: VALID_COMPANY_IDS },
    fullName: { type: String, required: [true, 'Agent name is required'], trim: true, maxlength: 150 },
    phone: { type: String, trim: true, default: '', maxlength: 50 },
    email: { type: String, trim: true, lowercase: true, default: '', maxlength: 200 },
    address: { type: String, trim: true, default: '', maxlength: 500 },
    notes: { type: String, trim: true, default: '', maxlength: 2000 },
    properties: [
      {
        _id: false,
        propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
        monthlyAmount: { type: Number, required: true, min: 0 },
        dueDay: { type: Number, default: 1, min: 1, max: 28 },
        startMonth: { type: String, required: true, match: [MONTH_RE, 'Start month must be YYYY-MM'] },
      },
    ],
    isArchived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

agentSchema.index({ companyId: 1, isArchived: 1, fullName: 1 });
agentSchema.index({ companyId: 1, 'properties.propertyId': 1 });

export const Agent = mongoose.model('Agent', agentSchema);
export default Agent;
