import mongoose from 'mongoose';

const sentAlertSchema = new mongoose.Schema(
  {
    propertyName: { type: String, required: true },
    documentTitle: { type: String, required: true },
    documentType: { type: String, default: 'Document' },
    expiryDate: { type: Date, required: true },
    daysRemaining: { type: Number, required: true },
    sentTo: { type: String, required: true },
    sentAt: { type: Date, default: Date.now },
    status: { type: String, enum: ['SENT', 'FAILED'], default: 'SENT' },
    errorMessage: { type: String, default: '' },
    milestone: { type: String, default: '' },
  },
  { _id: true }
);

const emailNotificationConfigSchema = new mongoose.Schema(
  {
    companyId: {
      type: String,
      default: 'GLOBAL',
    },
    // The recipient email(s) attached by the user to receive expiry warnings
    recipientEmail: {
      type: String,
      trim: true,
      default: '',
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    // Days before expiry to trigger alert emails
    alertDays: {
      type: [Number],
      default: [60, 45, 30, 14, 7, 0],
    },
    // Custom SMTP details (optional - falls back to .env if empty)
    smtpHost: {
      type: String,
      trim: true,
      default: '',
    },
    smtpPort: {
      type: Number,
      default: 587,
    },
    smtpSecure: {
      type: Boolean,
      default: false,
    },
    smtpUser: {
      type: String,
      trim: true,
      default: '',
    },
    smtpPass: {
      type: String,
      trim: true,
      default: '',
    },
    fromEmail: {
      type: String,
      trim: true,
      default: '',
    },
    fromName: {
      type: String,
      trim: true,
      default: 'UK Property Management Alerts',
    },
    lastCheckedAt: {
      type: Date,
      default: null,
    },
    lastEmailSentAt: {
      type: Date,
      default: null,
    },
    sentAlertsHistory: {
      type: [sentAlertSchema],
      default: [],
    },
    // MASTER SWITCH for all automatic emails (rent due + document expiry).
    // OFF by default: nothing is emailed automatically until someone presses
    // "Start alert system" in Settings.
    alertsSystemActive: {
      type: Boolean,
      default: false,
    },
    alertsActivatedAt: { type: Date, default: null },
    alertsActivatedBy: { type: String, trim: true, default: '' },
    alertsDeactivatedAt: { type: Date, default: null },
    // Prevents two server processes from emailing at the same time.
    alertsRunLockUntil: { type: Date, default: null },
    // Statutory certificate alerts already sent: "<propertyId>:<cert>:<expiry>:<milestone>".
    // Replaces a 3-day window that let the same alert repeat every few days.
    complianceAlertKeys: { type: [String], default: [] },
    // Automatic Tenant Rent Due Emailing (OFF by default until explicitly enabled)
    rentDueEmailEnabled: {
      type: Boolean,
      default: false,
    },
    rentDueReplyTo: {
      type: String,
      trim: true,
      default: 'ftaccountants@hotmail.com',
    },
    rentDueLastCheckedAt: {
      type: Date,
      default: null,
    },
    rentDueSentHistory: {
      type: [
        new mongoose.Schema(
          {
            scheduleId: { type: mongoose.Schema.Types.ObjectId, ref: 'RentSchedule' },
            // Set on reminders sent by hand for everything a lease owes.
            agreementId: { type: mongoose.Schema.Types.ObjectId, ref: 'TenancyAgreement' },
            tenantName: { type: String, default: '' },
            recipientType: { type: String, enum: ['TENANT', 'AGENT'], default: 'TENANT' },
            propertyName: { type: String, default: '' },
            billingMonth: { type: String, default: '' },
            dueDate: { type: Date },
            amountDue: { type: Number, default: 0 },
            sentTo: { type: String, required: true },
            replyTo: { type: String, default: 'ftaccountants@hotmail.com' },
            sentAt: { type: Date, default: Date.now },
            status: { type: String, enum: ['SENT', 'FAILED'], default: 'SENT' },
            errorMessage: { type: String, default: '' },
          },
          { _id: true }
        ),
      ],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

emailNotificationConfigSchema.index({ companyId: 1 }, { unique: true });

export const EmailNotificationConfig = mongoose.model('EmailNotificationConfig', emailNotificationConfigSchema);
export default EmailNotificationConfig;
