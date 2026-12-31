/**
 * Makes the files uploaded before private storage private too. The database is not touched: the pages keep
 * working, but the old public addresses stop opening. Run it only after the new version is live.
 *   node src/scripts/makeFilesPrivate.js          counts only
 *   node src/scripts/makeFilesPrivate.js --apply  makes the change
 */
import '../config/env.js';
import cloudinary, { configureCloudinary, CLOUDINARY_FOLDER } from '../config/cloudinary.js';

const apply = process.argv.includes('--apply');
if (!configureCloudinary()) throw new Error('The file storage login is not set.');

let found = 0;
let changed = 0;
for (const resource_type of ['image', 'raw', 'video']) {
  const files = [];
  let next_cursor;
  do {
    const page = await cloudinary.api.resources({ type: 'upload', resource_type, prefix: `${CLOUDINARY_FOLDER}/`, max_results: 500, next_cursor });
    files.push(...page.resources);
    next_cursor = page.next_cursor;
  } while (next_cursor);
  found += files.length;
  while (apply && files.length) {
    await Promise.all(files.splice(0, 5).map(async ({ public_id }) => {
      try {
        await cloudinary.uploader.rename(public_id, public_id, { resource_type, type: 'upload', to_type: 'authenticated', invalidate: true });
        changed += 1;
      } catch (error) {
        console.error('Not changed:', resource_type, public_id, error.message);
      }
    }));
  }
}
console.log(`Public files found: ${found}. Made private: ${changed}.`);
if (changed < found && apply) process.exitCode = 1;
