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

export const listStaff = (db) =>
  db.prepare("SELECT telegram_id FROM users WHERE role != 'customer' AND banned = 0 ORDER BY telegram_id").all();

export function setPendingStep(db, telegramId, step) {
  db.prepare('UPDATE users SET pending_step = ? WHERE telegram_id = ?').run(step, telegramId);
}
