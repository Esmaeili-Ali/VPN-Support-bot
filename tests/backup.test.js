import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/database.js';
import { findUser, makeOwner } from '../src/repositories/users.js';
import { checkBackup, createBackup, runBackup } from '../src/services/backup.js';
import { OWNER, setup } from './helpers.js';

const RESTORE = fileURLToPath(new URL('../scripts/restore.js', import.meta.url));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-backup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a backup is made once a day after 04:00 in Iran and sent to the owner', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-05T12:00:00+03:30') });
  const dir = tempDir(t);
  const { api, capture, db } = setup();
  const run = () => capture(() => runBackup(db, api, dir));
  const [sent] = await run();
  assert.deepEqual([sent.method, sent.chat_id], ['sendDocument', OWNER]);
  assert.deepEqual(readdirSync(dir), ['bot-2027-01-05.db']);
  assert.deepEqual(await run(), []);

  t.mock.timers.setTime(Date.parse('2027-01-06T03:59:00+03:30'));
  assert.deepEqual(await run(), []);
  t.mock.timers.setTime(Date.parse('2027-01-06T04:00:00+03:30'));
  assert.equal((await run()).length, 1);
  assert.deepEqual(readdirSync(dir), ['bot-2027-01-05.db', 'bot-2027-01-06.db']);
});

test('a failed upload is tried again with the same backup', async (t) => {
  const dir = tempDir(t);
  const { api, capture, db } = setup();
  const offline = { sendDocument: async () => { throw new Error('network down'); } };
  await assert.rejects(runBackup(db, offline, dir), /network down/);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal((await capture(() => runBackup(db, api, dir))).length, 1);
});

test('only the last 14 backups are kept, and other files are left alone', (t) => {
  const dir = tempDir(t);
  const { db } = setup();
  writeFileSync(join(dir, 'my-own-copy.db'), 'x');
  for (let day = 10; day < 30; day++) createBackup(db, dir, `2027-01-${day}`);
  const files = readdirSync(dir);
  assert.equal(files.length, 15);
  assert.ok(files.includes('my-own-copy.db') && files.includes('bot-2027-01-16.db') && !files.includes('bot-2027-01-15.db'));
});

test('a damaged file or another database is not accepted as a backup', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'broken.db'), 'this is not a database, only some text that is long enough');
  assert.throws(() => checkBackup(join(dir, 'broken.db')));
});

test('restore brings the old data back and keeps the current database', (t) => {
  const dir = tempDir(t);
  const database = join(dir, 'data', 'bot.db');
  const db = openDatabase(database);
  makeOwner(db, 1);
  const backup = createBackup(db, join(dir, 'data', 'backups'), '2027-01-05');
  makeOwner(db, 2);
  db.close();

  const restore = (file) => spawnSync(process.execPath, [RESTORE, file], { cwd: dir, encoding: 'utf8' });
  copyFileSync(database, join(dir, 'broken.db'));
  writeFileSync(join(dir, 'broken.db'), 'not a database');
  assert.notEqual(restore('broken.db').status, 0);
  assert.notEqual(restore('missing.db').status, 0);
  const untouched = openDatabase(database);
  assert.ok(findUser(untouched, 2));
  untouched.close();

  const result = restore(backup);
  assert.equal(result.status, 0, result.stderr);
  const restored = openDatabase(database);
  assert.ok(findUser(restored, 1));
  assert.equal(findUser(restored, 2), undefined);
  restored.close();
  const kept = readdirSync(join(dir, 'data')).find((name) => name.startsWith('before-restore-'));
  const previous = openDatabase(join(dir, 'data', kept, 'bot.db'));
  assert.ok(findUser(previous, 2));
  previous.close();
});
