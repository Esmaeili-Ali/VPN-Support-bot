import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Each entry runs once, in order. Never edit an entry that was already merged, add a new one.
const migrations = [
  `
  CREATE TABLE users (
    telegram_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  -- service, plan and price are copies, so later edits to a plan never change old sales.
  CREATE TABLE sold_urls (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users (telegram_id),
    service TEXT NOT NULL,
    plan TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0), -- final paid price in toman
    bought_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) -- UTC
  ) STRICT;

  CREATE INDEX sold_urls_user_id ON sold_urls (user_id);
  `,
  `
  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin', 'owner'));
  ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0, 1));
  ALTER TABLE users ADD COLUMN pending_step TEXT; -- what the user's next message is for, if anything

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL -- JSON
  ) STRICT;
  `,
];

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  // WAL lets you open the file in a database viewer while the bot is running.
  db.exec('PRAGMA journal_mode = WAL');

  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let i = version; i < migrations.length; i++) {
    db.exec(`BEGIN IMMEDIATE; ${migrations[i]} PRAGMA user_version = ${i + 1}; COMMIT;`);
  }
  return db;
}
