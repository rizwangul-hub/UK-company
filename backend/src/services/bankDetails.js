import crypto from 'crypto';

/**
 * Bank details are locked (AES-256-GCM) before they are written to the database, so a stolen copy of the
 * database or of a backup does not show them. The key is BANK_DETAILS_KEY in the server's settings, never in
 * the database or the code. Without the key locked values cannot be read by anyone, so it must be kept safe.
 */
const PREFIX = 'locked:v1:';
const FIELDS = ['sortCode', 'accountNumber', 'iban'];

const key = () => {
  const text = (process.env.BANK_DETAILS_KEY || '').trim();
  return text.length >= 32 ? crypto.createHash('sha256').update(text).digest() : null;
};

const isLocked = (value) => typeof value === 'string' && value.startsWith(PREFIX);

export const lock = (value) => {
  const secret = key();
  if (!secret || typeof value !== 'string' || !value.trim() || isLocked(value)) return value;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
  const body = Buffer.concat([cipher.update(value.trim(), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
};

/** A value that cannot be unlocked is returned as it is: saving it again then changes nothing. */
export const unlock = (value) => {
  if (!isLocked(value)) return value;
  try {
    const bytes = Buffer.from(value.slice(PREFIX.length), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    console.error('[Bank details] A saved value could not be unlocked. BANK_DETAILS_KEY is missing or is not the key it was saved with.');
    return value;
  }
};

/** Mongoose plugin: locks the bank fields on every write and unlocks them on every read. */
export const lockBankDetails = (schema) => {
  for (const field of FIELDS) {
    schema.path(field).set(lock);
    schema.path(field).get(unlock);
  }
  for (const option of ['toJSON', 'toObject']) {
    const given = schema.get(option) || {};
    schema.set(option, { ...given, getters: true, virtuals: Boolean(given.virtuals) });
  }
  // Lean results are plain objects without getters.
  schema.post(['find', 'findOne', 'findOneAndUpdate', 'findOneAndDelete'], (result) => {
    for (const record of [result].flat()) {
      if (!record || record.$__) continue;
      for (const field of FIELDS) if (isLocked(record[field])) record[field] = unlock(record[field]);
    }
  });
};

/** Locks the details saved before the key was set. Runs at every start; does nothing when all are locked. */
export const lockSavedBankDetails = async (models) => {
  if (!key()) return 0;
  let changed = 0;
  for (const model of models) {
    const plain = { $type: 'string', $not: new RegExp(`^(\\s*$|${PREFIX})`) };
    const records = await model.collection.find({ $or: FIELDS.map((field) => ({ [field]: plain })) }).toArray();
    for (const record of records) {
      const old = {};
      const locked = {};
      for (const field of FIELDS) {
        const value = lock(record[field]);
        if (value === record[field]) continue;
        if (unlock(value) !== record[field].trim()) throw new Error('A bank detail did not unlock correctly; nothing was changed.');
        old[field] = record[field];
        locked[field] = value;
      }
      // Only if nobody has changed the record in the meantime.
      const { modifiedCount } = await model.collection.updateOne({ _id: record._id, ...old }, { $set: locked });
      changed += modifiedCount;
    }
  }
  return changed;
};
