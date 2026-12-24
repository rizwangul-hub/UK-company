import mongoose from 'mongoose';

/** These tests write and delete records, so they only ever run against a database on this computer. */
export const connectTestDatabase = async () => {
  if (mongoose.connection.readyState === 1) return;
  const uri = process.env.MONGO_URI || '';
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(uri)) {
    throw new Error('Refusing to run: MONGO_URI is not a database on this computer. Point it at a local test database.');
  }
  await mongoose.connect(uri, { dbName: process.env.DB_NAME || 'uk_test' });
};
