import { apiError } from '../utils/apiResponse.js';
import { companyHasFile, readStoredFile, sendFile } from '../services/fileStore.js';

/**
 * Open an uploaded file. Only for a signed-in user, and only if a record of the active company holds it.
 * GET /api/files?url=<the address saved in the record>
 */
export const openStoredFile = async (req, res) => {
  try {
    const { url } = req.query;
    if (!(await companyHasFile(url, req.companyId))) return apiError(res, 'File not found in this company', 404);
    const file = await readStoredFile(url);
    if (!file) return apiError(res, 'This file is not in the file storage any more.', 404);
    return sendFile(res, file);
  } catch (error) {
    console.error('[Stored file] Could not open:', error.message);
    return apiError(res, 'This file could not be opened. Please try again.', 502);
  }
};
