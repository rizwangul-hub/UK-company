import mongoose from 'mongoose';
import { VALID_COMPANY_IDS } from '../config/companies.js';

/** Cash flow choices of one company. A typed balance is used until the bank entries are newer than it. */
const cashFlowSettingsSchema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, enum: VALID_COMPANY_IDS, unique: true },
    cushion: { type: Number, default: 2000, min: 0 },
    typedBalance: { type: Number, default: null },
    typedBalanceDate: { type: String, default: '' },
  },
  { timestamps: true }
);

export const CashFlowSettings = mongoose.model('CashFlowSettings', cashFlowSettingsSchema);
export default CashFlowSettings;
