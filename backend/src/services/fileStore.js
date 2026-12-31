import mongoose from 'mongoose';
import cloudinary, { isCloudinaryConfigured, CLOUDINARY_FOLDER } from '../config/cloudinary.js';
import { VALID_COMPANY_IDS } from '../config/companies.js';

/**
 * Uploaded files (passports, leases, receipts). They are kept private: the address saved in the database
 * opens nothing by itself, and only openStoredFile, after sign-in, can fetch the file.
 */
export const asDataUrl = (file) => `data:${file.mimetype || 'application/octet-stream'};base64,${file.buffer.toString('base64')}`;

export const saveFile = async (file, companyId, folder) => {
  if (!isCloudinaryConfigured()) return asDataUrl(file);
  const result = await new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        { folder: `${CLOUDINARY_FOLDER}/${companyId}/${folder}`, resource_type: 'auto', type: 'authenticated' },
        (error, uploaded) => (error ? reject(error) : resolve(uploaded))
      )
      .end(file.buffer);
  });
  // The signature in the address would open the file for anyone who has it, so it is not kept.
  return result.secure_url.replace(/\/s--[^/]+--\//, '/');
};

/** The parts of a file address in our own storage, or null for any other address. */
export const parseStoredUrl = (address) => {
  if (!isCloudinaryConfigured() || typeof address !== 'string' || !URL.canParse(address)) return null;
  const url = new URL(address);
  const [cloud, resourceType, type, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (url.hostname !== 'res.cloudinary.com' || cloud !== process.env.CLOUDINARY_CLOUD_NAME) return null;
  if (!['image', 'video', 'raw'].includes(resourceType) || !['upload', 'authenticated'].includes(type)) return null;
  const version = rest.findIndex((part) => /^v\d+$/.test(part));
  const path = rest.slice(version + 1).join('/');
  if (!path.startsWith(`${CLOUDINARY_FOLDER}/`)) return null;
  const [, id, format] = resourceType === 'raw' ? [null, path, ''] : path.match(/^(.*?)(?:\.([^./]+))?$/);
  return { resourceType, type, publicId: id, format: format || '' };
};

// Files saved before they were made private still have an "upload" address, so both kinds are tried.
const kinds = ({ type }) => (type === 'authenticated' ? ['authenticated', 'upload'] : ['upload', 'authenticated']);

/** Fetch a file from our own storage with the server's login. Returns null when it is not there. */
export const readStoredFile = async (address) => {
  const file = parseStoredUrl(address);
  if (!file) return null;
  for (const type of kinds(file)) {
    const response = await fetch(cloudinary.utils.private_download_url(file.publicId, file.format, {
      resource_type: file.resourceType,
      type,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }));
    if (response.ok) {
      return {
        buffer: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get('content-type') || 'application/octet-stream',
      };
    }
    await response.body?.cancel();
    if (response.status !== 404) console.error('[Stored file] Storage answered', response.status);
  }
  return null;
};

export const removeFile = async (address) => {
  const file = parseStoredUrl(address);
  if (!file) return;
  for (const type of kinds(file)) {
    const { result } = await cloudinary.uploader.destroy(file.publicId, { resource_type: file.resourceType, type, invalidate: true });
    if (result === 'ok') return;
  }
};

/** Every place in a record that holds a file address, for example "receiptUrl" or "documents.url". */
const addressPaths = (schema, prefix = '') => {
  const paths = [];
  schema.eachPath((name, type) => {
    if (type.schema) paths.push(...addressPaths(type.schema, `${prefix}${name}.`));
    else if (type.instance === 'String' && /url$/i.test(name) && name !== 'actionUrl') paths.push(prefix + name);
  });
  return paths;
};

/** True when a record of this company holds the file. */
export const companyHasFile = async (address, companyId) => {
  const file = parseStoredUrl(address);
  if (!file) return false;
  // Newer files have their company in the path.
  const [owner] = file.publicId.slice(CLOUDINARY_FOLDER.length + 1).split('/');
  if (VALID_COMPANY_IDS.includes(owner) && owner !== companyId) return false;
  const found = await Promise.all(Object.values(mongoose.models).filter((model) => model.schema.path('companyId')).map((model) => {
    const paths = addressPaths(model.schema);
    return paths.length ? model.exists({ companyId, $or: paths.map((path) => ({ [path]: address })) }) : null;
  }));
  return found.some(Boolean);
};

export const sendFile = (res, { buffer, contentType, fileName }) => {
  const safeName = String(fileName || 'document').replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(buffer);
};
