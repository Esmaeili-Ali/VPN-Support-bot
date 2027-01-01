// The inviter is saved only when the user is new, so a later invite link changes nothing.
export function registerUser(db, { id, username, first_name: firstName }, inviterCode = null) {
  return db
    .prepare(
      `INSERT INTO users (telegram_id, username, first_name, referral_code, referred_by)
       VALUES (?, ?, ?, lower(hex(randomblob(6))), (SELECT telegram_id FROM users WHERE referral_code = ?))
       ON CONFLICT (telegram_id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name,
         referral_code = coalesce(referral_code, excluded.referral_code)
       RETURNING *`,
    )
    .get(id, username ?? null, firstName, inviterCode);
}

// Invited users who received at least one purchase.
export const countQualifiedReferrals = (db, telegramId) =>
  db
    .prepare(
      `SELECT count(*) AS count FROM users WHERE referred_by = ?
         AND EXISTS (SELECT 1 FROM orders WHERE user_id = users.telegram_id AND status = 'COMPLETED')`,
    )
    .get(telegramId).count;

export function makeOwner(db, telegramId) {
  db.prepare(
    `INSERT INTO users (telegram_id, role) VALUES (?, 'owner')
     ON CONFLICT (telegram_id) DO UPDATE SET role = 'owner'`,
  ).run(telegramId);
}

export const findUser = (db, telegramId) => db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);

export const listOwners = (db) => db.prepare("SELECT * FROM users WHERE role = 'owner'").all();
export const listAdmins = (db) => db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY telegram_id").all();

// shortcut: shows the top 50 salesmen, add pages when there are more. Any user can still be opened by ID.
export const listSalesmen = (db) =>
  db.prepare('SELECT * FROM users WHERE salesman_level > 0 ORDER BY salesman_level DESC, telegram_id LIMIT 50').all();

// Returns false if the user does not have the expected role, so an owner can never be changed here.
export const setRole = (db, telegramId, from, to) =>
  db.prepare('UPDATE users SET role = ?, pending_step = NULL WHERE telegram_id = ? AND role = ?').run(to, telegramId, from)
    .changes > 0;

// Everyone with at least one qualified invite.
export const listInviters = (db) =>
  db
    .prepare(
      `SELECT referred_by AS id, count(*) AS invites FROM users
       WHERE referred_by IS NOT NULL
         AND EXISTS (SELECT 1 FROM orders WHERE user_id = users.telegram_id AND status = 'COMPLETED')
       GROUP BY referred_by`,
    )
    .all();

// Returns false if this level was already asked, decided or given.
export const proposeLevel = (db, telegramId, level) =>
  db
    .prepare(
      `UPDATE users SET pending_level = ?1, asked_level = ?1
       WHERE telegram_id = ?2 AND asked_level < ?1 AND salesman_level < ?1 AND banned = 0`,
    )
    .run(level, telegramId).changes > 0;

export const listPendingPromotions = (db) =>
  db.prepare('SELECT telegram_id FROM users WHERE pending_level > 0 ORDER BY telegram_id LIMIT 10').all();

export const countPendingPromotions = (db) =>
  db.prepare('SELECT count(*) AS count FROM users WHERE pending_level > 0').get().count;

// Returns false if this request is no longer open.
export const decidePromotion = (db, telegramId, level, approved) =>
  db
    .prepare(
      `UPDATE users SET salesman_level = CASE WHEN ? THEN pending_level ELSE salesman_level END, pending_level = 0
       WHERE telegram_id = ? AND pending_level = ?`,
    )
    .run(approved ? 1 : 0, telegramId, level).changes > 0;

// Set by hand. Levels the user has already reached count as decided, so they are not proposed again.
export function setSalesmanLevel(db, telegramId, level, reached) {
  db.prepare(
    'UPDATE users SET salesman_level = ?, pending_level = 0, asked_level = max(asked_level, ?) WHERE telegram_id = ?',
  ).run(level, reached, telegramId);
}

export const listStaff = (db) =>
  db
    .prepare("SELECT telegram_id, support_muted_on FROM users WHERE role != 'customer' AND banned = 0 ORDER BY telegram_id")
    .all();

// column is one of the mute columns in services/stock-alerts.js.
export function setStockMuted(db, telegramId, column, date) {
  db.prepare(`UPDATE users SET ${column} = ? WHERE telegram_id = ?`).run(date, telegramId);
}

export function setSupportMuted(db, telegramId, date) {
  db.prepare('UPDATE users SET support_muted_on = ? WHERE telegram_id = ?').run(date, telegramId);
}

export function setPendingStep(db, telegramId, step) {
  db.prepare('UPDATE users SET pending_step = ? WHERE telegram_id = ?').run(step, telegramId);
}
