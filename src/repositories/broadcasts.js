const now = () => new Date().toISOString();

export const countAudience = (db) => db.prepare('SELECT count(*) AS count FROM users WHERE banned = 0').get().count;

export const getBroadcast = (db, id) => db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(id);

export const addDraft = (db, authorId, messageId) =>
  db
    .prepare('INSERT INTO broadcasts (author_id, message_id, created_at) VALUES (?, ?, ?) RETURNING *')
    .get(authorId, messageId, now());

export function setButtons(db, id, buttons) {
  db.prepare("UPDATE broadcasts SET buttons = ? WHERE id = ? AND status = 'DRAFT'").run(JSON.stringify(buttons), id);
}

// Returns false if it was already started or cancelled, so a double press sends nothing twice.
export const startBroadcast = (db, id) =>
  db
    .prepare("UPDATE broadcasts SET status = 'SENDING', started_at = ?, total = ? WHERE id = ? AND status = 'DRAFT'")
    .run(now(), countAudience(db), id).changes > 0;

export const getSendingBroadcast = (db) =>
  db.prepare("SELECT * FROM broadcasts WHERE status = 'SENDING' ORDER BY id LIMIT 1").get();

// Goes through users by ID, so last_user_id is all that is needed to continue after a restart.
export const getNextRecipient = (db, { last_user_id: lastUserId, started_at: startedAt }) =>
  db
    .prepare('SELECT telegram_id FROM users WHERE telegram_id > ? AND banned = 0 AND joined_at <= ? ORDER BY telegram_id LIMIT 1')
    .get(lastUserId, startedAt)?.telegram_id;

// result is 'sent', 'blocked' or 'failed'.
export function recordRecipient(db, id, userId, result) {
  db.prepare(`UPDATE broadcasts SET last_user_id = ?, ${result} = ${result} + 1 WHERE id = ?`).run(userId, id);
}

// Ends a draft or a running broadcast. Returns false if it had already ended.
export const finishBroadcast = (db, id, status) =>
  db
    .prepare("UPDATE broadcasts SET status = ?, finished_at = ? WHERE id = ? AND status IN ('DRAFT', 'SENDING')")
    .run(status, now(), id).changes > 0;
