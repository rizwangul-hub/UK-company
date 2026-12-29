import EmailNotificationConfig from '../models/EmailNotificationConfig.js';
import { evaluateAndSendExpiryEmails } from './documentExpiryEmailEngine.js';
import { evaluateAndSendRentDueEmails } from './rentDueEmailEngine.js';

/**
 * Email Alert System — one master switch for all automatic emails:
 *  - Rent due notices to the managing agent, or to the tenant when we manage it ourselves (rent due date reached and not yet paid)
 *  - Document / certificate / tenancy expiry alerts to the agent
 *
 * OFF by default. Nothing is emailed automatically until "Start alert system"
 * is pressed in Settings.
 */

const LOCK_MINUTES = 15;

const rentEnvKillSwitchOn = () =>
  String(process.env.AUTO_RENT_DUE_EMAIL_ENABLED || '').trim().toLowerCase() === 'false';

const smtpConfigured = (config) =>
  Boolean(
    (config?.smtpUser || process.env.SMTP_USER || process.env.EMAIL_USER) &&
      (config?.smtpPass || process.env.SMTP_PASS || process.env.EMAIL_PASS)
  );

export async function getAlertConfig() {
  let config = await EmailNotificationConfig.findOne({ companyId: 'GLOBAL' });
  if (!config) config = await EmailNotificationConfig.create({ companyId: 'GLOBAL' });
  return config;
}

export function describeAlertSystem(config) {
  return {
    active: Boolean(config?.alertsSystemActive),
    activatedAt: config?.alertsActivatedAt || null,
    activatedBy: config?.alertsActivatedBy || '',
    deactivatedAt: config?.alertsDeactivatedAt || null,
    documentAlertsEnabled: Boolean(config?.enabled),
    rentDueEmailEnabled: Boolean(config?.rentDueEmailEnabled),
    rentEnvKillSwitch: rentEnvKillSwitchOn(),
    recipientEmail: config?.recipientEmail || '',
    smtpConfigured: smtpConfigured(config),
    lastDocumentCheckAt: config?.lastCheckedAt || null,
    lastRentCheckAt: config?.rentDueLastCheckedAt || null,
  };
}

/** Take a short lock so only one server process runs the email engines at a time. */
async function acquireRunLock(now = new Date()) {
  const locked = await EmailNotificationConfig.findOneAndUpdate(
    {
      companyId: 'GLOBAL',
      $or: [{ alertsRunLockUntil: null }, { alertsRunLockUntil: { $lt: now } }],
    },
    { $set: { alertsRunLockUntil: new Date(now.getTime() + LOCK_MINUTES * 60 * 1000) } },
    { new: true }
  );
  return Boolean(locked);
}

async function releaseRunLock() {
  await EmailNotificationConfig.updateOne({ companyId: 'GLOBAL' }, { $set: { alertsRunLockUntil: null } });
}

/**
 * Run both engines for all companies, if the alert system is ON.
 * Used by the server timer, the cron endpoint and right after activation.
 */
export async function runScheduledAlerts({ source = 'scheduler' } = {}) {
  const config = await getAlertConfig();
  if (!config.alertsSystemActive) {
    return { ran: false, reason: 'Alert system is OFF.', source };
  }
  if (!(await acquireRunLock())) {
    return { ran: false, reason: 'Another alert run is already in progress.', source };
  }
  try {
    const documents = await evaluateAndSendExpiryEmails();
    const rent = await evaluateAndSendRentDueEmails();
    return { ran: true, source, documents, rent };
  } finally {
    await releaseRunLock().catch(() => {});
  }
}

/** What would be emailed right now — sends nothing, changes nothing. */
export async function previewAlerts() {
  const [documents, rent] = await Promise.all([
    evaluateAndSendExpiryEmails({ dryRun: true }),
    evaluateAndSendRentDueEmails({ dryRun: true }),
  ]);
  return {
    documents: { wouldSend: documents.wouldSendCount, items: documents.preview, error: documents.errors?.[0] || null },
    rent: { wouldSend: rent.wouldSendCount, items: rent.preview, skippedNoEmail: rent.skippedNoEmailCount, skipped: rent.skipped, error: rent.errors?.[0] || null },
  };
}

export async function activateAlertSystem({ userEmail = '' } = {}) {
  const config = await getAlertConfig();
  config.alertsSystemActive = true;
  config.enabled = true;
  config.rentDueEmailEnabled = true;
  config.alertsActivatedAt = new Date();
  config.alertsActivatedBy = userEmail;
  await config.save();
  const firstRun = await runScheduledAlerts({ source: 'activation' });
  return { status: describeAlertSystem(await getAlertConfig()), firstRun };
}

export async function deactivateAlertSystem() {
  const config = await getAlertConfig();
  config.alertsSystemActive = false;
  config.alertsDeactivatedAt = new Date();
  await config.save();
  return { status: describeAlertSystem(config) };
}
