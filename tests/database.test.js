import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/db/database.js';
import { findSoldUrl, saveSoldUrl } from '../src/repositories/sold-urls.js';

const sale = { url: 'https://sub.example/a', userId: 1, service: 'Normal', plan: '10GB', price: 180000 };

function openWithUsers(path = ':memory:') {
  const db = openDatabase(path);
  db.exec('INSERT INTO users (telegram_id) VALUES (1), (2)');
  return db;
}

test('a sold url keeps its user, service, plan, price and exact time', () => {
  const db = openWithUsers();
  const before = Date.now();
  saveSoldUrl(db, sale);
  const { bought_at: boughtAt, ...row } = findSoldUrl(db, sale.url);

  assert.deepEqual(row, { id: 1, url: sale.url, user_id: 1, service: 'Normal', plan: '10GB', price: 180000 });
  assert.match(boughtAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(Math.abs(Date.parse(boughtAt) - before) < 5000);
});

test('the same url can never be sold twice', () => {
  const db = openWithUsers();
  saveSoldUrl(db, sale);
  assert.throws(() => saveSoldUrl(db, { ...sale, userId: 2 }), /UNIQUE constraint failed: sold_urls.url/);
  assert.equal(findSoldUrl(db, sale.url).user_id, 1);
});

test('unknown users and invalid prices are rejected', () => {
  const db = openWithUsers();
  assert.throws(() => saveSoldUrl(db, { ...sale, userId: 99 }), /FOREIGN KEY/);
  assert.throws(() => saveSoldUrl(db, { ...sale, price: -1 }), /CHECK/);
  assert.throws(() => saveSoldUrl(db, { ...sale, price: 10.5 }), /REAL value in INTEGER column/);
  assert.equal(findSoldUrl(db, sale.url), undefined);
});

test('a user with a sold url cannot be deleted', () => {
  const db = openWithUsers();
  saveSoldUrl(db, sale);
  assert.throws(() => db.exec('DELETE FROM users WHERE telegram_id = 1'), /FOREIGN KEY/);
});

test('data survives a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'data', 'bot.db');

  const first = openWithUsers(path);
  saveSoldUrl(first, sale);
  first.close();

  const second = openDatabase(path);
  assert.equal(findSoldUrl(second, sale.url).user_id, 1);
  second.close();
});
