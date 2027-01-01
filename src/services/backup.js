import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GrammyError, InputFile } from 'grammy';
import { logError } from '../bot/bot.js';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { listOwners } from '../repositories/users.js';
import { iranTime } from '../utils/time.js';

const HOUR = 60 * 60_000;
const BACKUP_HOUR = 4;
const KEEP = 14;
const MAX_UPLOAD = 50 * 1024 * 1024; // Telegram's limit for bots
const BACKUP_NAME = /^bot-\d{4}-\d{2}-\d{2}\.db$/;

// Throws if the file is damaged or is not a database of this bot.
export function checkBackup(path) {
  const backup = new DatabaseSync(path, { readOnly: true });
  try {
    const { integrity_check: result } = backup.prepare('PRAGMA integrity_check').get();
    if (result !== 'ok') throw new Error(`Backup is damaged: ${result}`);
    backup.prepare('SELECT count(*) FROM users').get();
  } finally {
    backup.close();
  }
}

// Writes a complete copy, checks it, and only then gives it its real name.
export function createBackup(db, dir, date) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `bot-${date}.db`);
  const unfinished = `${path}.tmp`;
  rmSync(unfinished, { force: true });
  db.prepare('VACUUM INTO ?').run(unfinished);
  checkBackup(unfinished);
  renameSync(unfinished, path);

  const old = readdirSync(dir).filter((name) => BACKUP_NAME.test(name)).sort().slice(0, -KEEP);
  for (const name of old) rmSync(join(dir, name));
  return path;
}

async function sendBackup(db, api, path) {
  const tooBig = statSync(path).size > MAX_UPLOAD;
  for (const { telegram_id: ownerId } of listOwners(db)) {
    try {
      if (tooBig) {
        await api.sendMessage(ownerId, `⚠️ نسخه پشتیبان امروز ساخته شد، اما برای تلگرام بزرگ است. آن را از این مسیر بردارید:\n${path}`);
      } else {
        await api.sendDocument(ownerId, new InputFile(path), {
          caption: '💾 نسخه پشتیبان امروز\n\nاین فایل اطلاعات مشتریان و لینک‌های فروخته‌شده را دارد. آن را برای کسی نفرستید.',
        });
      }
    } catch (error) {
      if (!(error instanceof GrammyError) || error.error_code >= 429) throw error;
      logError(error, { job: 'backup' });
    }
  }
}

let running = false;

// Once a day after 04:00 Iran time. If the bot was off, it happens at the next start.
// A failed upload is tried again without making a new backup.
export async function runBackup(db, api, dir) {
  if (running) return;
  running = true;
  try {
    const { date } = iranTime(new Date(Date.now() - BACKUP_HOUR * HOUR));
    if (getSetting(db, 'backup_for') !== date) {
      createBackup(db, dir, date);
      saveSetting(db, 'backup_for', date);
    }
    if (getSetting(db, 'backup_sent_for') !== date) {
      await sendBackup(db, api, join(dir, `bot-${date}.db`));
      saveSetting(db, 'backup_sent_for', date);
    }
  } finally {
    running = false;
  }
}

export const backupDaily = (db, api) => runBackup(db, api, 'data/backups');
