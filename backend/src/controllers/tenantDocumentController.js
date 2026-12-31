import TenantDocument, { TENANT_STANDARD_DOCUMENTS } from '../models/TenantDocument.js';
import Tenant from '../models/Tenant.js';
import { asDataUrl, removeFile, saveFile } from '../services/fileStore.js';
import { apiSuccess, apiError } from '../utils/apiResponse.js';

const dropFile = (fileUrl) => removeFile(fileUrl).catch((e) => console.warn('[File storage delete notice]', e.message));

/**
 * Get all documents for a specific tenant
 */
export const getTenantDocuments = async (req, res) => {
  try {
    const { tenantId } = req.params;

    const tenant = await Tenant.findOne({ _id: tenantId, companyId: req.companyId });
    if (!tenant) {
      return apiError(res, 'Tenant not found in this company', 404);
    }

    const documents = await TenantDocument.find({ tenantId, companyId: req.companyId })
      .sort({ createdAt: -1 });

    return apiSuccess(res, {
      documents,
      standardList: TENANT_STANDARD_DOCUMENTS,
      total: documents.length,
    });
  } catch (error) {
    return apiError(res, error.message || 'Failed to fetch tenant documents', 500, error);
  }
};

/**
 * Upload or replace a document for a tenant
 */
export const uploadTenantDocument = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { documentName, documentType = 'standard', expiryDate, notes } = req.body;

    if (!documentName) {
      return apiError(res, 'Document name is required', 400);
    }

    const tenant = await Tenant.findOne({ _id: tenantId, companyId: req.companyId });
    if (!tenant) {
      return apiError(res, 'Tenant not found in this company', 404);
    }

    if (!req.file) {
      return apiError(res, 'Please select a file to upload', 400);
    }

    let fileUrl;
    try {
      fileUrl = await saveFile(req.file, req.companyId, `tenants/${tenantId}`);
    } catch (cloudErr) {
      console.warn('[File storage notice, keeping the file in the database]', cloudErr.message);
      fileUrl = asDataUrl(req.file);
    }

    const parsedExpiryDate = expiryDate ? new Date(expiryDate) : null;

    let docRecord;

    if (documentType === 'standard') {
      const existingDoc = await TenantDocument.findOne({
        companyId: req.companyId,
        tenantId,
        documentName,
        documentType: 'standard',
      });

      if (existingDoc) {
        await dropFile(existingDoc.fileUrl);

        existingDoc.fileUrl = fileUrl;
        existingDoc.originalFileName = req.file.originalname;
        existingDoc.fileType = req.file.mimetype;
        existingDoc.fileSize = req.file.size;
        if (String(existingDoc.expiryDate || '') !== String(parsedExpiryDate || '')) {
          // New expiry date = renewed document: restart its expiry reminders.
          existingDoc.remindersTriggered = [];
        }
        existingDoc.expiryDate = parsedExpiryDate;
        existingDoc.notes = notes !== undefined ? notes : existingDoc.notes;
        existingDoc.uploadedAt = new Date();

        await existingDoc.save();
        docRecord = existingDoc;
      }
    }

    if (!docRecord) {
      docRecord = await TenantDocument.create({
        companyId: req.companyId,
        tenantId,
        documentName,
        documentType: documentType === 'custom' ? 'custom' : 'standard',
        fileUrl,
        originalFileName: req.file.originalname,
        fileType: req.file.mimetype,
        fileSize: req.file.size,
        expiryDate: parsedExpiryDate,
        notes: notes || '',
        uploadedAt: new Date(),
      });
    }

    return apiSuccess(res, docRecord, `Document "${documentName}" successfully saved.`, 201);
  } catch (error) {
    return apiError(res, error.message || 'Failed to upload tenant document', 500, error);
  }
};

/**
 * Update an existing tenant document (e.g. expiry date or notes)
 */
export const updateTenantDocument = async (req, res) => {
  try {
    const { documentId } = req.params;
    const { expiryDate, notes, documentName } = req.body;

    const doc = await TenantDocument.findOne({ _id: documentId, companyId: req.companyId });
    if (!doc) {
      return apiError(res, 'Tenant document not found in this company', 404);
    }

    if (expiryDate !== undefined) {
      const newExpiry = expiryDate ? new Date(expiryDate) : null;
      if (String(doc.expiryDate || '') !== String(newExpiry || '')) {
        // New expiry date = renewed document: restart its expiry reminders.
        doc.remindersTriggered = [];
      }
      doc.expiryDate = newExpiry;
    }
    if (notes !== undefined) doc.notes = notes;
    if (documentName !== undefined && doc.documentType === 'custom') {
      doc.documentName = documentName;
    }

    if (req.file) {
      const newUrl = await saveFile(req.file, req.companyId, `tenants/${doc.tenantId}`);
      await dropFile(doc.fileUrl);
      doc.fileUrl = newUrl;

      doc.originalFileName = req.file.originalname;
      doc.fileType = req.file.mimetype;
      doc.fileSize = req.file.size;
      doc.uploadedAt = new Date();
    }

    await doc.save();
    return apiSuccess(res, doc, 'Document updated successfully.');
  } catch (error) {
    return apiError(res, error.message || 'Failed to update tenant document', 500, error);
  }
};

/**
 * Delete a tenant document
 */
export const deleteTenantDocument = async (req, res) => {
  try {
    const { documentId } = req.params;

    const doc = await TenantDocument.findOne({ _id: documentId, companyId: req.companyId });
    if (!doc) {
      return apiError(res, 'Document not found in this company', 404);
    }

    await dropFile(doc.fileUrl);

    await TenantDocument.deleteOne({ _id: documentId });

    return apiSuccess(res, null, 'Document deleted successfully.');
  } catch (error) {
    return apiError(res, error.message || 'Failed to delete tenant document', 500, error);
  }
};
