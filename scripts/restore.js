// Puts a backup back in place of the current database. Stop the bot first.
// Usage: npm run restore -- data/backups/bot-2027-01-02.db
import { copyFileSync, existsSync, mkdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkBackup } from '../src/services/backup.js';

const DATABASE = 'data/bot.db';
const backup = process.argv[2];

if (!backup || !existsSync(backup)) {
  console.error('Backup file not found. Usage: npm run restore -- data/backups/bot-2027-01-02.db');
  process.exit(1);
}
checkBackup(backup);
mkdirSync('data', { recursive: true });
copyFileSync(backup, `${DATABASE}.restoring`);

// The current database is kept, never deleted. The -wal and -shm files belong to it and must move with it.
const kept = join('data', `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
mkdirSync(kept);
try {
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(DATABASE + suffix)) renameSync(DATABASE + suffix, join(kept, `bot.db${suffix}`));
  }
} catch (error) {
  // The database file moves first, so if it is in use nothing has moved yet.
  rmSync(`${DATABASE}.restoring`);
  if (existsSync(DATABASE)) rmdirSync(kept);
  console.error(`Could not move the current database (${error.code}). Is the bot still running? Stop it and try again.`);
  process.exit(1);
}
renameSync(`${DATABASE}.restoring`, DATABASE);
console.log(`Restored ${backup}. The previous database is in ${kept}.`);
