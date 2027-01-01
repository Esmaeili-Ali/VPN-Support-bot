export function registerUser(db, { id, username, first_name: firstName }) {
  return db
    .prepare(
      `INSERT INTO users (telegram_id, username, first_name) VALUES (?, ?, ?)
       ON CONFLICT (telegram_id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name
       RETURNING *`,
    )
    .get(id, username ?? null, firstName);
}

export function makeOwner(db, telegramId) {
  db.prepare(
    `INSERT INTO users (telegram_id, role) VALUES (?, 'owner')
     ON CONFLICT (telegram_id) DO UPDATE SET role = 'owner'`,
  ).run(telegramId);
}

export function setPendingStep(db, telegramId, step) {
  db.prepare('UPDATE users SET pending_step = ? WHERE telegram_id = ?').run(step, telegramId);
}
