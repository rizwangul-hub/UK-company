import PropertyDocument from '../models/PropertyDocument.js';
import Property from '../models/Property.js';
import Unit from '../models/Unit.js';
import Tenant from '../models/Tenant.js';
import TenancyAgreement from '../models/TenancyAgreement.js';
import TenantDocument from '../models/TenantDocument.js';
import User from '../models/User.js';
import EmailNotificationConfig from '../models/EmailNotificationConfig.js';
import { sendDocumentExpiryAlertEmail } from './emailService.js';

/**
 * Evaluates all documents across all properties and sends expiry alert emails
 * to the attached recipient email address.
 */
export const evaluateAndSendExpiryEmails = async ({ targetCompanyId = null, forceSend = false, dryRun = false } = {}) => {
  const results = {
    dryRun,
    wouldSendCount: 0,
    preview: [],
    skippedDisabled: false,
    evaluatedCount: 0,
    emailsSent: 0,
    alreadyNotifiedCount: 0,
    failedCount: 0,
    errors: [],
    recipient: '',
  };

  try {
    // 1. Get or create notification config
    let config = await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' });
    if (!config && dryRun) {
      config = new EmailNotificationConfig({ companyId: 'GLOBAL' });
    } else if (!config) {
      // Find operator user email as default
      const defaultUser = await User.findOne({ isActive: true }).lean();
      config = await EmailNotificationConfig.create({
        companyId: 'GLOBAL',
        recipientEmail: defaultUser?.email || '',
        enabled: true,
        alertDays: [60, 45, 30, 14, 7, 0],
      });
    }

    // Master switch: no bulk/automatic emails at all until the alert system is started.
    if (!dryRun && !config.alertsSystemActive) {
      results.skippedDisabled = true;
      return { ...results, message: 'The email alert system is OFF. Start it in Settings to send alerts.' };
    }

    if (!dryRun && !config.enabled && !forceSend) {
      results.skippedDisabled = true;
      return { ...results, message: 'Expiry email alerts are disabled in settings.' };
    }

    const recipientEmail = config.recipientEmail?.trim();
    if (!recipientEmail && !dryRun) {
      return { ...results, message: 'No recipient email attached to receive alerts.' };
    }

    results.recipient = recipientEmail || '';
    const now = new Date();
    // In preview mode: count what would be emailed, send and save nothing.
    const previewInstead = (item) => {
      results.wouldSendCount++;
      if (results.preview.length < 50) results.preview.push(item);
    };
    const sentComplianceKeys = new Set(config.complianceAlertKeys || []);
    const todayMs = now.getTime();
    const thresholdDays = (config.alertDays && config.alertDays.length > 0) ? config.alertDays : [60, 45, 30, 14, 7, 0];
    const maxThreshold = Math.max(...thresholdDays);

    // 2. Process PropertyDocument items
    const docQuery = {
      isActive: true,
      status: { $ne: 'ARCHIVED' },
      isMissing: false,
      expiryDate: { $ne: null },
    };
    if (targetCompanyId) docQuery.companyId = targetCompanyId;

    const documents = await PropertyDocument.find(docQuery).populate('propertyId', 'name addressLine1 postcode');
    results.evaluatedCount += documents.length;

    for (const doc of documents) {
      if (!doc.expiryDate) continue;

      const expiryMs = new Date(doc.expiryDate).getTime();
      const diffDays = Math.ceil((expiryMs - todayMs) / (1000 * 60 * 60 * 24));

      // Only evaluate if within the maximum threshold or already expired
      if (diffDays > maxThreshold) continue;

      let milestone = null;
      if (diffDays < 0) milestone = 'EXPIRED';
      else if (diffDays === 0) milestone = '0_DAYS';
      else if (diffDays <= 7 && thresholdDays.includes(7)) milestone = '7_DAYS';
      else if (diffDays <= 14 && thresholdDays.includes(14)) milestone = '14_DAYS';
      else if (diffDays <= 30 && thresholdDays.includes(30)) milestone = '30_DAYS';
      else if (diffDays <= 45 && thresholdDays.includes(45)) milestone = '45_DAYS';
      else if (diffDays <= 60 && thresholdDays.includes(60)) milestone = '60_DAYS';

      if (!milestone) continue;

      const emailMilestoneTag = `EMAIL_${milestone}`;
      if (!forceSend && doc.remindersTriggered.includes(emailMilestoneTag)) {
        results.alreadyNotifiedCount++;
        continue;
      }

      const propName = doc.propertyId?.name || 'Property';
      const propAddress = doc.propertyId?.addressLine1 ? `${doc.propertyId.addressLine1}${doc.propertyId.postcode ? ` (${doc.propertyId.postcode})` : ''}` : '';

      if (dryRun) {
        previewInstead({ type: 'Property document', title: doc.title, property: propName, expiryDate: doc.expiryDate, daysRemaining: diffDays });
        continue;
      }

      // Send the warning email
      const emailRes = await sendDocumentExpiryAlertEmail({
        toEmail: recipientEmail,
        propertyName: propName,
        propertyAddress: propAddress,
        documentTitle: doc.title,
        documentCategory: doc.category || 'Safety & Compliance',
        expiryDate: doc.expiryDate,
        daysRemaining: diffDays,
        config,
      });

      if (emailRes.success) {
        doc.remindersTriggered.push(emailMilestoneTag);
        doc.lastReminderSentAt = now;
        await doc.save();

        config.sentAlertsHistory.unshift({
          propertyName: propName,
          documentTitle: doc.title,
          documentType: doc.category || 'Document',
          expiryDate: doc.expiryDate,
          daysRemaining: diffDays,
          sentTo: recipientEmail,
          sentAt: now,
          status: 'SENT',
          milestone,
        });

        results.emailsSent++;
      } else {
        results.failedCount++;
        results.errors.push(`Failed for "${doc.title}": ${emailRes.error}`);

        config.sentAlertsHistory.unshift({
          propertyName: propName,
          documentTitle: doc.title,
          documentType: doc.category || 'Document',
          expiryDate: doc.expiryDate,
          daysRemaining: diffDays,
          sentTo: recipientEmail,
          sentAt: now,
          status: 'FAILED',
          errorMessage: emailRes.error || 'Dispatch error',
          milestone,
        });
      }
    }

    // 3. Process Property Compliance statutory certificates (Gas Safety, EICR, EPC)
    const propQuery = { isActive: { $ne: false } };
    if (targetCompanyId) propQuery.companyId = targetCompanyId;
    const properties = await Property.find(propQuery).lean();

    for (const prop of properties) {
      const checks = [
        { title: 'Gas Safety Certificate (CP12)', date: prop.compliance?.gasSafetyExpiryDate, key: 'GAS_SAFETY' },
        { title: 'Electrical Installation Condition Report (EICR)', date: prop.compliance?.eicrExpiryDate, key: 'EICR' },
        { title: 'Energy Performance Certificate (EPC)', date: prop.compliance?.epcExpiryDate, key: 'EPC' },
      ];

      for (const check of checks) {
        if (!check.date) continue;
        results.evaluatedCount++;

        const expMs = new Date(check.date).getTime();
        const diffD = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));
        if (diffD > maxThreshold) continue;

        let m = null;
        if (diffD < 0) m = 'EXPIRED';
        else if (diffD === 0) m = '0_DAYS';
        else if (diffD <= 7 && thresholdDays.includes(7)) m = '7_DAYS';
        else if (diffD <= 14 && thresholdDays.includes(14)) m = '14_DAYS';
        else if (diffD <= 30 && thresholdDays.includes(30)) m = '30_DAYS';
        else if (diffD <= 45 && thresholdDays.includes(45)) m = '45_DAYS';
        else if (diffD <= 60 && thresholdDays.includes(60)) m = '60_DAYS';

        if (!m) continue;

        // One email per certificate, expiry date and milestone. A renewed certificate
        // (new expiry date) starts a fresh set of reminders.
        const certKey = `${prop._id}:${check.key}:${new Date(check.date).toISOString().slice(0, 10)}:${m}`;
        if (!forceSend && sentComplianceKeys.has(certKey)) {
          results.alreadyNotifiedCount++;
          continue;
        }

        if (dryRun) {
          previewInstead({ type: 'Safety certificate', title: check.title, property: prop.name, expiryDate: check.date, daysRemaining: diffD });
          continue;
        }

        const emailRes = await sendDocumentExpiryAlertEmail({
          toEmail: recipientEmail,
          propertyName: prop.name,
          propertyAddress: prop.addressLine1 || '',
          documentTitle: check.title,
          documentCategory: 'Statutory Safety Certificate',
          expiryDate: check.date,
          daysRemaining: diffD,
          config,
        });

        if (emailRes.success) {
          sentComplianceKeys.add(certKey);
          config.sentAlertsHistory.unshift({
            propertyName: prop.name,
            documentTitle: check.title,
            documentType: 'Statutory Certificate',
            expiryDate: check.date,
            daysRemaining: diffD,
            sentTo: recipientEmail,
            sentAt: now,
            status: 'SENT',
            milestone: m,
          });
          results.emailsSent++;
        } else {
          results.failedCount++;
          results.errors.push(`Failed for "${check.title}" at ${prop.name}: ${emailRes.error}`);
        }
      }
    }

    // 4. Process TenantDocument items (19 Standard & Custom UK Tenant documents)
    const tenantDocQuery = {
      isActive: true,
      expiryDate: { $ne: null },
    };
    if (targetCompanyId) tenantDocQuery.companyId = targetCompanyId;

    const tenantDocuments = await TenantDocument.find(tenantDocQuery).populate('tenantId', 'fullName email phone');
    results.evaluatedCount += tenantDocuments.length;

    for (const tDoc of tenantDocuments) {
      if (!tDoc.expiryDate) continue;

      const expiryMs = new Date(tDoc.expiryDate).getTime();
      const diffDays = Math.ceil((expiryMs - todayMs) / (1000 * 60 * 60 * 24));

      if (diffDays > maxThreshold) continue;

      let milestone = null;
      if (diffDays < 0) milestone = 'EXPIRED';
      else if (diffDays === 0) milestone = '0_DAYS';
      else if (diffDays <= 7 && thresholdDays.includes(7)) milestone = '7_DAYS';
      else if (diffDays <= 14 && thresholdDays.includes(14)) milestone = '14_DAYS';
      else if (diffDays <= 30 && thresholdDays.includes(30)) milestone = '30_DAYS';
      else if (diffDays <= 45 && thresholdDays.includes(45)) milestone = '45_DAYS';
      else if (diffDays <= 60 && thresholdDays.includes(60)) milestone = '60_DAYS';

      if (!milestone) continue;

      const emailMilestoneTag = `EMAIL_${milestone}`;
      if (!forceSend && tDoc.remindersTriggered && tDoc.remindersTriggered.includes(emailMilestoneTag)) {
        results.alreadyNotifiedCount++;
        continue;
      }

      if (dryRun) {
        previewInstead({ type: 'Tenant document', title: tDoc.documentName, property: tDoc.tenantId?.fullName || 'Tenant', expiryDate: tDoc.expiryDate, daysRemaining: diffDays });
        continue;
      }

      // Find any active tenancy for this tenant to provide property/unit context
      let activeTenancy = null;
      if (tDoc.tenantId?._id) {
        activeTenancy = await TenancyAgreement.findOne({
          tenantId: tDoc.tenantId._id,
          status: 'ACTIVE',
        })
          .populate('propertyId', 'name addressLine1 postcode')
          .populate('unitId', 'unitName')
          .lean();
      }

      const tenantName = tDoc.tenantId?.fullName || 'Tenant';
      const tenantPhone = tDoc.tenantId?.phone || '';
      const tenantEmail = tDoc.tenantId?.email || '';
      const propName = activeTenancy?.propertyId?.name || 'Assigned Property';
      const propAddress = activeTenancy?.propertyId?.addressLine1 ? `${activeTenancy.propertyId.addressLine1}${activeTenancy.propertyId.postcode ? ` (${activeTenancy.propertyId.postcode})` : ''}` : '';
      const unitName = activeTenancy?.unitId?.unitName || '';

      const emailRes = await sendDocumentExpiryAlertEmail({
        toEmail: recipientEmail,
        propertyName: propName,
        propertyAddress: propAddress,
        unitName,
        tenantName,
        tenantPhone,
        tenantEmail,
        documentTitle: tDoc.documentName,
        documentCategory: 'Tenant Document',
        expiryDate: tDoc.expiryDate,
        daysRemaining: diffDays,
        config,
      });

      if (emailRes.success) {
        if (!tDoc.remindersTriggered) tDoc.remindersTriggered = [];
        tDoc.remindersTriggered.push(emailMilestoneTag);
        tDoc.lastReminderSentAt = now;
        await tDoc.save();

        config.sentAlertsHistory.unshift({
          propertyName: `${tenantName} · ${propName}`,
          documentTitle: tDoc.documentName,
          documentType: 'Tenant Document',
          expiryDate: tDoc.expiryDate,
          daysRemaining: diffDays,
          sentTo: recipientEmail,
          sentAt: now,
          status: 'SENT',
          milestone,
        });

        results.emailsSent++;
      } else {
        results.failedCount++;
        results.errors.push(`Failed for tenant doc "${tDoc.documentName}": ${emailRes.error}`);

        config.sentAlertsHistory.unshift({
          propertyName: `${tenantName} · ${propName}`,
          documentTitle: tDoc.documentName,
          documentType: 'Tenant Document',
          expiryDate: tDoc.expiryDate,
          daysRemaining: diffDays,
          sentTo: recipientEmail,
          sentAt: now,
          status: 'FAILED',
          errorMessage: emailRes.error || 'Dispatch error',
          milestone,
        });
      }
    }

    // 5. Process Tenancy Agreements (AST lease expiry 1 month before)
    const tenancyQuery = {
      status: 'ACTIVE',
      endDate: { $ne: null },
    };
    if (targetCompanyId) tenancyQuery.companyId = targetCompanyId;

    const tenancies = await TenancyAgreement.find(tenancyQuery)
      .populate('tenantId', 'fullName email phone')
      .populate('propertyId', 'name addressLine1 postcode')
      .populate('unitId', 'unitName');

    results.evaluatedCount += tenancies.length;

    for (const ten of tenancies) {
      if (!ten.endDate) continue;

      const expMs = new Date(ten.endDate).getTime();
      const diffD = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));

      if (diffD > maxThreshold) continue;

      let m = null;
      if (diffD < 0) m = 'EXPIRED';
      else if (diffD === 0) m = '0_DAYS';
      else if (diffD <= 7 && thresholdDays.includes(7)) m = '7_DAYS';
      else if (diffD <= 14 && thresholdDays.includes(14)) m = '14_DAYS';
      else if (diffD <= 30 && thresholdDays.includes(30)) m = '30_DAYS';
      else if (diffD <= 45 && thresholdDays.includes(45)) m = '45_DAYS';
      else if (diffD <= 60 && thresholdDays.includes(60)) m = '60_DAYS';

      if (!m) continue;

      const emailMilestoneTag = `EMAIL_${m}`;
      if (!forceSend && ten.remindersTriggered && ten.remindersTriggered.includes(emailMilestoneTag)) {
        results.alreadyNotifiedCount++;
        continue;
      }

      const tenantName = ten.tenantId?.fullName || 'Tenant';
      const propName = ten.propertyId?.name || 'Property';
      const unitName = ten.unitId?.unitName || '';

      if (dryRun) {
        previewInstead({ type: 'Tenancy agreement', title: `Tenancy Agreement (${ten.agreementRef || ten.leaseType || 'AST'})`, property: `${tenantName} · ${propName}`, expiryDate: ten.endDate, daysRemaining: diffD });
        continue;
      }

      const emailRes = await sendDocumentExpiryAlertEmail({
        toEmail: recipientEmail,
        propertyName: propName,
        propertyAddress: ten.propertyId?.addressLine1 || '',
        unitName,
        tenantName,
        tenantPhone: ten.tenantId?.phone || '',
        tenantEmail: ten.tenantId?.email || '',
        documentTitle: `Tenancy Agreement (${ten.agreementRef || ten.leaseType || 'AST'})`,
        documentCategory: 'Tenancy Agreement',
        expiryDate: ten.endDate,
        daysRemaining: diffD,
        config,
      });

      if (emailRes.success) {
        if (!ten.remindersTriggered) ten.remindersTriggered = [];
        ten.remindersTriggered.push(emailMilestoneTag);
        ten.lastReminderSentAt = now;
        await ten.save();

        config.sentAlertsHistory.unshift({
          propertyName: `${tenantName} · ${propName}`,
          documentTitle: `Tenancy Agreement (${ten.agreementRef || ten.leaseType || 'AST'})`,
          documentType: 'Tenancy Agreement',
          expiryDate: ten.endDate,
          daysRemaining: diffD,
          sentTo: recipientEmail,
          sentAt: now,
          status: 'SENT',
          milestone: m,
        });

        results.emailsSent++;
      } else {
        results.failedCount++;
        results.errors.push(`Failed for tenancy agreement "${ten.agreementRef}": ${emailRes.error}`);
      }
    }

    if (dryRun) {
      results.message = `${results.wouldSendCount} document alert email(s) would be sent now.`;
      return results;
    }

    // Keep the newest 2000 certificate keys (plenty for every property's certificates).
    config.complianceAlertKeys = Array.from(sentComplianceKeys).slice(-2000);

    // Limit sent history to last 50 records
    if (config.sentAlertsHistory.length > 50) {
      config.sentAlertsHistory = config.sentAlertsHistory.slice(0, 50);
    }

    config.lastCheckedAt = now;
    if (results.emailsSent > 0) {
      config.lastEmailSentAt = now;
    }
    await config.save();

  } catch (err) {
    console.error('[DocumentExpiryEmailEngine] Error during evaluation:', err);
    results.errors.push(err.message);
  }

  return results;
};

export default {
  evaluateAndSendExpiryEmails,
};
