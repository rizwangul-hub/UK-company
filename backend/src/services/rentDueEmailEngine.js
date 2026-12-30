import RentSchedule from '../models/RentSchedule.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import EmailNotificationConfig from '../models/EmailNotificationConfig.js';
import { sendRentDueNoticeEmail } from './emailService.js';
import { sendOfficeRentAlert } from './officeRentAlert.js';
import { recipientsForBills } from './rentReminderRecipient.js';
import { withRentReceived } from './rentBillService.js';

/**
 * Checks whether automatic rent due emailing is active.
 * Remains OFF by default until both the env kill-switch is not 'false'
 * and config.rentDueEmailEnabled is explicitly true.
 */
export const isRentDueEmailingActive = (config, env = process.env) => {
  if (String(env.AUTO_RENT_DUE_EMAIL_ENABLED || '').trim().toLowerCase() === 'false') {
    return false;
  }
  // Both the master "alert system" switch and the rent-due toggle must be on.
  return Boolean(config?.alertsSystemActive) && Boolean(config?.rentDueEmailEnabled);
};

/**
 * Pure check for whether a RentSchedule is eligible for an automatic due-date notice.
 * Only sends when:
 * - Not already sent (dueNoticeSentAt is null)
 * - Not PAID and has outstanding balance > 0
 * - dueDate is today or within the past 7 days (prevents blasting old historical arrears on activation)
 */
export const isScheduleDueForNotice = (schedule, now = new Date()) => {
  if (!schedule || !schedule.dueDate || schedule.dueNoticeSentAt) {
    return false;
  }
  if (schedule.status === 'PAID') {
    return false;
  }
  const outstanding =
    schedule.outstandingAmount !== undefined
      ? Number(schedule.outstandingAmount)
      : Math.max(0, Number(schedule.expectedAmount || 0) - Number(schedule.paidAmount || 0));
  if (outstanding <= 0) {
    return false;
  }

  const endOfTodayUTC = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    23,
    59,
    59,
    999
  );
  const sevenDaysAgoUTC = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() - 7,
    0,
    0,
    0,
    0
  );
  const dueMs = new Date(schedule.dueDate).getTime();
  if (Number.isNaN(dueMs)) return false;

  return dueMs >= sevenDaysAgoUTC && dueMs <= endOfTodayUTC;
};

/**
 * Ensures RentSchedule entries exist for the current billing month for all ACTIVE TenancyAgreements.
 */
export const ensureCurrentMonthRentSchedules = async ({ targetCompanyId = null, now = new Date() } = {}) => {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const billingMonth = `${y}-${String(m).padStart(2, '0')}`;
  const monthEnd = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

  // An active tenancy runs month to month after its fixed term, so its end date does not stop the bills.
  const agreementQuery = {
    status: 'ACTIVE',
    startDate: { $lte: monthEnd },
  };
  if (targetCompanyId) agreementQuery.companyId = targetCompanyId;

  const activeAgreements = await TenancyAgreement.find(agreementQuery).lean();
  let createdCount = 0;

  for (const agreement of activeAgreements) {
    const existing = await RentSchedule.findOne({
      companyId: agreement.companyId,
      agreementId: agreement._id,
      billingMonth,
    }).lean();

    if (!existing) {
      const dueDay = Math.min(Math.max(Number(agreement.rentDueDay) || 1, 1), 28);
      const dueDate = new Date(Date.UTC(y, m - 1, dueDay));

      await RentSchedule.create({
        companyId: agreement.companyId,
        agreementId: agreement._id,
        tenantId: agreement.tenantId,
        propertyId: agreement.propertyId,
        unitId: agreement.unitId || null,
        billingMonth,
        dueDate,
        expectedAmount: agreement.rentAmount,
        paidAmount: 0,
      });
      createdCount++;
    }
  }

  return { billingMonth, createdCount };
};

/**
 * Evaluates all due RentSchedules and dispatches rent due notice emails: to the agent
 * when an agent manages the letting, otherwise to the tenant.
 * Uses configured SMTP credentials (pixxtechinfo@gmail.com) and sets Reply-To to ftaccountants@hotmail.com.
 * The office gets one alert per run that lists every rent and who was written to.
 */
export const evaluateAndSendRentDueEmails = async ({
  targetCompanyId = null,
  forceSend = false,
  dryRun = false, // preview only: send nothing, change nothing
  now = new Date(),
} = {}) => {
  const results = {
    dryRun,
    wouldSendCount: 0,
    preview: [],
    skippedDisabled: false,
    evaluatedCount: 0,
    emailsSent: 0,
    skippedNoEmailCount: 0,
    skipped: [], // who could not be written to, and why
    failedCount: 0,
    officeAlertSent: false,
    createdSchedulesCount: 0,
    errors: [],
  };

  try {
    let config = await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' });
    if (!config && dryRun) {
      config = new EmailNotificationConfig({ companyId: 'GLOBAL' });
    } else if (!config) {
      config = await EmailNotificationConfig.create({
        companyId: 'GLOBAL',
        rentDueEmailEnabled: false,
        rentDueReplyTo: process.env.RENT_DUE_REPLY_TO || 'ftaccountants@hotmail.com',
      });
    }

    if (!dryRun && !forceSend && !isRentDueEmailingActive(config)) {
      results.skippedDisabled = true;
      return {
        ...results,
        message: 'Automatic tenant rent due emailing is currently disabled.',
      };
    }

    // Ensure current month's schedules exist for active tenancy agreements
    if (!dryRun) {
      const ensured = await ensureCurrentMonthRentSchedules({ targetCompanyId, now });
      results.createdSchedulesCount = ensured.createdCount;
    }

    const endOfTodayUTC = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999)
    );
    const sevenDaysAgoUTC = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 7, 0, 0, 0, 0)
    );

    const query = {
      dueNoticeSentAt: null,
      status: { $in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
      tenantId: { $ne: null },
      dueDate: { $gte: sevenDaysAgoUTC, $lte: endOfTodayUTC },
    };
    if (targetCompanyId) query.companyId = targetCompanyId;

    const schedules = await RentSchedule.find(query)
      .populate('tenantId', 'fullName email phone')
      .populate('propertyId', 'name addressLine1 postcode')
      .populate('unitId', 'unitName');

    results.evaluatedCount = schedules.length;
    const replyToEmail =
      config.rentDueReplyTo || process.env.RENT_DUE_REPLY_TO || 'ftaccountants@hotmail.com';

    // Rent that came in through the bank counts as paid, so those tenants are not chased.
    const bills = await withRentReceived(schedules.map((s) => s.toObject()));
    const recipients = await recipientsForBills(bills);

    const emailConfig = {
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecure: config.smtpSecure,
      smtpUser: config.smtpUser,
      smtpPass: config.smtpPass,
      fromEmail: config.fromEmail,
      fromName: 'Kamran Ijaz & Fahad Rasheed (FT Accountants)',
      replyTo: replyToEmail,
      bcc: '', // the office gets its own alert below instead of a copy of each reminder
    };
    const officeRows = [];
    const officeIds = [];

    for (const [i, schedule] of schedules.entries()) {
      const bill = bills[i];
      if (!isScheduleDueForNotice(bill, now)) {
        continue;
      }

      const tenantName = schedule.tenantId?.fullName || 'Valued Tenant';
      const propertyName = schedule.propertyId?.name || 'Leased Property';
      const unitName = schedule.unitId?.unitName || '';
      const recipient = recipients.get(String(schedule._id));
      const sentTo = recipient.email;
      const amountDue =
        bill.outstandingAmount > 0 ? bill.outstandingAmount : bill.expectedAmount;
      // A reminder that could not go out is tried again on every run, but the office hears of it once.
      const tellOffice = (status) => {
        if (dryRun || (status !== 'SENT' && schedule.officeAlertedAt)) return;
        officeIds.push(schedule._id);
        officeRows.push({
          companyId: schedule.companyId, propertyName, unitName, tenantName, dueDate: schedule.dueDate, amountDue,
          status, sentTo, recipientType: recipient.type, recipientName: recipient.name, problem: recipient.problem,
        });
      };
      if (!sentTo) {
        tellOffice('SKIPPED');
        results.skippedNoEmailCount++;
        if (results.skipped.length < 50) results.skipped.push({ tenantName, propertyName, unitName, reason: recipient.problem });
        continue;
      }
      const paymentReference = `RENT-${(schedule.billingMonth || '').replace('-', '')}-${tenantName
        .slice(0, 4)
        .toUpperCase()}`;

      if (dryRun) {
        results.wouldSendCount++;
        if (results.preview.length < 50) {
          results.preview.push({ tenantName, tenantEmail: sentTo, recipientType: recipient.type, recipientName: recipient.name, propertyName, unitName, amountDue, dueDate: schedule.dueDate });
        }
        continue;
      }

      const sendRes = await sendRentDueNoticeEmail({
        tenantName,
        tenantEmail: sentTo,
        agentName: recipient.type === 'AGENT' ? recipient.name : '',
        propertyName,
        unitName,
        amountDue,
        dueDate: schedule.dueDate,
        paymentReference,
        notes: schedule.notes || '',
        config: emailConfig,
      });

      tellOffice(sendRes.success ? 'SENT' : 'FAILED');
      if (sendRes.success) {
        schedule.dueNoticeSentAt = now;
        schedule.dueNoticeSentTo = sentTo;
        schedule.dueNoticeMessageId = sendRes.messageId || '';
        await schedule.save();

        config.rentDueSentHistory.unshift({
          scheduleId: schedule._id,
          tenantName,
          propertyName,
          billingMonth: schedule.billingMonth,
          dueDate: schedule.dueDate,
          amountDue,
          sentTo, recipientType: recipient.type,
          replyTo: replyToEmail,
          sentAt: now,
          status: 'SENT',
        });
        results.emailsSent++;
      } else {
        config.rentDueSentHistory.unshift({
          scheduleId: schedule._id,
          tenantName,
          propertyName,
          billingMonth: schedule.billingMonth,
          dueDate: schedule.dueDate,
          amountDue,
          sentTo, recipientType: recipient.type,
          replyTo: replyToEmail,
          sentAt: now,
          status: 'FAILED',
          errorMessage: sendRes.error || 'Unknown SMTP error',
        });
        results.failedCount++;
        results.errors.push(`${sentTo}: ${sendRes.error}`);
      }
    }

    if (officeRows.length) {
      const officeRes = await sendOfficeRentAlert({ rows: officeRows, to: replyToEmail, config: emailConfig, now });
      results.officeAlertSent = officeRes.success;
      if (officeRes.success) await RentSchedule.updateMany({ _id: { $in: officeIds } }, { $set: { officeAlertedAt: now } });
      else results.errors.push(`Office alert to ${replyToEmail}: ${officeRes.error}`);
    }

    if (dryRun) {
      return {
        ...results,
        message: `${results.wouldSendCount} rent email(s) would be sent now.`,
      };
    }

    if (config.rentDueSentHistory.length > 100) {
      config.rentDueSentHistory = config.rentDueSentHistory.slice(0, 100);
    }
    config.rentDueLastCheckedAt = now;
    await config.save();

    return {
      ...results,
      message: `Evaluated ${results.evaluatedCount} due rent schedule(s); sent ${results.emailsSent} email(s).`,
    };
  } catch (error) {
    console.error('[RentDueEmailEngine] Error:', error);
    return {
      ...results,
      errors: [error.message],
      message: error.message || 'Rent due email evaluation failed.',
    };
  }
};

export default {
  isRentDueEmailingActive,
  isScheduleDueForNotice,
  ensureCurrentMonthRentSchedules,
  evaluateAndSendRentDueEmails,
};
