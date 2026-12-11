import express from 'express';
import multer from 'multer';
import {
  getPropertyDocuments,
  createPropertyDocument,
  updatePropertyDocument,
  uploadDocumentVersion,
  downloadDocument,
  downloadDocumentVersion,
  deletePropertyDocument,
  getCouncilApplications,
  createCouncilApplication,
  updateCouncilApplication,
  addCouncilCorrespondence,
  getComplianceOverview,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  runRemindersCheck,
  exportComplianceReport,
  getEmailSettings,
  updateEmailSettings,
  sendTestNotificationEmail,
  triggerExpiryEmailCheckNow,
  getAlertSystemStatus,
  previewAlertSystem,
  startAlertSystem,
  stopAlertSystem,
} from '../controllers/complianceController.js';
import { protect } from '../middleware/auth.js';
import { requireCompanyContext } from '../middleware/companyContext.js';

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max for PDFs and high-res drawings
});

const router = express.Router();

router.use(protect, requireCompanyContext);

// Overview, Reminders & In-App Notifications
router.get('/overview', getComplianceOverview);
router.get('/notifications', getNotifications);
router.patch('/notifications/:id/read', markNotificationRead);
router.post('/notifications/mark-all-read', markAllNotificationsRead);
router.post('/reminders/check', runRemindersCheck);
router.get('/reports/export', exportComplianceReport);

// Document Expiry Email Notifications & Alert Center
router.get('/email-settings', getEmailSettings);
router.put('/email-settings', updateEmailSettings);
router.post('/email-settings/test', sendTestNotificationEmail);
router.post('/email-settings/check-now', triggerExpiryEmailCheckNow);

// Email Alert System master switch (OFF until started)
router.get('/alert-system', getAlertSystemStatus);
router.post('/alert-system/preview', previewAlertSystem);
router.post('/alert-system/start', startAlertSystem);
router.post('/alert-system/stop', stopAlertSystem);

// Council Applications & Correspondence
router.get('/council-applications', getCouncilApplications);
router.get('/properties/:propertyId/council-applications', getCouncilApplications);
router.post('/properties/:propertyId/council-applications', createCouncilApplication);
router.put('/council-applications/:id', updateCouncilApplication);
router.post('/council-applications/:id/correspondence', upload.single('file'), addCouncilCorrespondence);

// Property Document Center
router.get('/properties/:propertyId/documents', getPropertyDocuments);
router.post('/properties/:propertyId/documents', upload.single('file'), createPropertyDocument);
router.put('/documents/:id', updatePropertyDocument);
router.post('/documents/:id/version', upload.single('file'), uploadDocumentVersion);
router.get('/documents/:id/download', downloadDocument);
router.get('/documents/:id/versions/:versionIndex/download', downloadDocumentVersion);
router.delete('/documents/:id', deletePropertyDocument);

export default router;
