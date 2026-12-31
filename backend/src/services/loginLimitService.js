import crypto from 'crypto';
import LoginAttempt from '../models/LoginAttempt.js';

const WINDOW_MS = 15 * 60 * 1000;
// Five tries from one place. The higher limit for the account itself stops guessing from many places,
// without letting a stranger lock the real user out after a few tries.
const PER_PLACE = 5;
const PER_ACCOUNT = 30;

const keysFor = (email, ip) => [[`place|${email}|${ip}`, PER_PLACE], [`account|${email}`, PER_ACCOUNT]]
  .map(([text, limit]) => ({ id: crypto.createHash('sha256').update(text).digest('hex'), limit }));

/**
 * Count one try before the password is checked, so many tries sent at the same moment are all counted.
 * Returns the minutes to wait (0 when this try is allowed), and whether the limit was passed just now.
 */
export const countLoginTry = async (email, ip) => {
  const now = new Date();
  const running = { $gt: ['$expiresAt', now] };
  for (const { id, limit } of keysFor(email, ip)) {
    const entry = await LoginAttempt.collection.findOneAndUpdate(
      { _id: id },
      [{ $set: {
        count: { $cond: [running, { $add: ['$count', 1] }, 1] },
        expiresAt: { $cond: [running, '$expiresAt', new Date(now.getTime() + WINDOW_MS)] },
      } }],
      { upsert: true, returnDocument: 'after' }
    );
    // Tries refused for this place are not counted against the account.
    if (entry.count > limit) {
      return { waitMinutes: Math.max(1, Math.ceil((entry.expiresAt - now) / 60000)), justReached: entry.count === limit + 1 };
    }
  }
  return { waitMinutes: 0, justReached: false };
};

/** A correct password clears the count. */
export const clearLoginTries = (email, ip) =>
  LoginAttempt.deleteMany({ _id: { $in: keysFor(email, ip).map(({ id }) => id) } });
