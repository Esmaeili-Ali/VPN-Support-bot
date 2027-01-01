import { transaction } from '../db/database.js';
import { getPlan, takeUnsoldUrl } from './catalog.js';
import { saveSoldUrl } from './sold-urls.js';

export const PAGE_SIZE = 5;

// Takes a Telegram ID or a username. Old usernames can match more than one person.
export const findCustomers = (db, text) =>
  /^\d{1,15}$/.test(text)
    ? db.prepare('SELECT * FROM users WHERE telegram_id = ?').all(Number(text))
    : db
        .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE ORDER BY telegram_id LIMIT 10')
        .all(text.replace(/^@/, ''));

export const getCustomerStats = (db, userId) =>
  db
    .prepare(
      `SELECT
         (SELECT count(*) FROM orders WHERE user_id = ?1 AND status = 'COMPLETED') AS purchases,
         (SELECT coalesce(sum(price), 0) FROM orders WHERE user_id = ?1 AND status = 'COMPLETED') AS paid,
         (SELECT count(*) FROM orders WHERE user_id = ?1) AS orders,
         (SELECT count(*) FROM sold_urls WHERE user_id = ?1) AS urls,
         (SELECT count(*) FROM tickets WHERE user_id = ?1) AS tickets`,
    )
    .get(userId);

export const listSoldUrls = (db, userId, page) =>
  db
    .prepare('SELECT * FROM sold_urls WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(userId, PAGE_SIZE, page * PAGE_SIZE);
export const listOrders = (db, userId, page) =>
  db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(userId, PAGE_SIZE, page * PAGE_SIZE);
export const listUserTickets = (db, userId, page) =>
  db
    .prepare('SELECT * FROM tickets WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(userId, PAGE_SIZE, page * PAGE_SIZE);

// Returns how many spam warnings the user has now.
export const addFloodWarning = (db, userId) =>
  db
    .prepare('UPDATE users SET flood_warnings = flood_warnings + 1 WHERE telegram_id = ? RETURNING flood_warnings')
    .get(userId).flood_warnings;

// Only customers can be banned. Unbanning also clears spam warnings.
// Returns false for staff and when nothing changes.
export const setBanned = (db, userId, banned) =>
  db
    .prepare(
      `UPDATE users SET banned = ?1, flood_warnings = CASE WHEN ?1 THEN flood_warnings ELSE 0 END
       WHERE telegram_id = ?2 AND role = 'customer' AND banned != ?1`,
    )
    .run(banned ? 1 : 0, userId).changes > 0;

export function setPersonalDiscount(db, userId, percent) {
  db.prepare('UPDATE users SET personal_discount = ? WHERE telegram_id = ?').run(percent, userId);
}

export const getSoldUrl = (db, id) => db.prepare('SELECT * FROM sold_urls WHERE id = ?').get(id);

// Gives one unsold URL for free. urlsBefore is how many URLs the customer had when staff confirmed,
// so pressing the button twice gives only one. Returns undefined if that changed or the plan is empty.
export function giveUrl(db, userId, planId, urlsBefore) {
  return transaction(db, () => {
    const plan = getPlan(db, planId);
    if (!plan?.stock || getCustomerStats(db, userId).urls !== urlsBefore) return undefined;
    const url = takeUnsoldUrl(db, planId);
    return saveSoldUrl(db, { url, userId, service: plan.service_name, plan: plan.name, price: 0 });
  });
}
