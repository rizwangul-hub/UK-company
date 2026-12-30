import mongoose from 'mongoose';

/** Sign-in tries in the last few minutes. Kept in the database so a server restart does not reset the count. */
const loginAttemptSchema = new mongoose.Schema({
  _id: String, // a hash, so no email or address is stored
  count: Number,
  expiresAt: { type: Date, expires: 0 },
}, { versionKey: false });

export default mongoose.models.LoginAttempt || mongoose.model('LoginAttempt', loginAttemptSchema);
