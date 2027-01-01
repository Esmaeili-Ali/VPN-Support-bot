import { transaction } from '../db/database.js';

const HAS_CONTENT = 'coalesce(download_url, install, import_steps, ping, connect, video) IS NOT NULL';

export const getApp = (db, id) => db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
export const listApps = (db, device) => db.prepare('SELECT * FROM apps WHERE device = ? ORDER BY position').all(device);
export const listVisibleApps = (db, device) =>
  db.prepare('SELECT * FROM apps WHERE device = ? AND visible = 1 ORDER BY position').all(device);

// Returns the new app, or undefined if this device already has an app with that name.
export const addApp = (db, device, name) =>
  db
    .prepare(
      `INSERT INTO apps (device, name, position)
       VALUES (?1, ?2, (SELECT coalesce(max(position), 0) + 1 FROM apps WHERE device = ?1))
       ON CONFLICT (device, name) DO NOTHING RETURNING *`,
    )
    .get(device, name);

export const renameApp = (db, id, name) =>
  db.prepare('UPDATE OR IGNORE apps SET name = ? WHERE id = ?').run(name, id).changes > 0;

// part must be one of the PARTS keys in services/tutorials.js. An app that becomes empty is hidden.
export function setAppPart(db, id, part, value) {
  transaction(db, () => {
    db.prepare(`UPDATE apps SET ${part} = ? WHERE id = ?`).run(value, id);
    db.prepare(`UPDATE apps SET visible = 0 WHERE id = ? AND NOT (${HAS_CONTENT})`).run(id);
  });
}

// Returns false for an app without any content.
export const setAppVisible = (db, id, visible) =>
  db.prepare(`UPDATE apps SET visible = ? WHERE id = ? AND ${HAS_CONTENT}`).run(visible, id).changes > 0;

// Swaps places with the app above or below it. Does nothing at either end.
export function moveApp(db, { id, device, position }, direction) {
  const other = db
    .prepare(
      direction === 'up'
        ? 'SELECT id, position FROM apps WHERE device = ? AND position < ? ORDER BY position DESC LIMIT 1'
        : 'SELECT id, position FROM apps WHERE device = ? AND position > ? ORDER BY position LIMIT 1',
    )
    .get(device, position);
  if (!other) return;
  transaction(db, () => {
    const place = db.prepare('UPDATE apps SET position = ? WHERE id = ?');
    place.run(other.position, id);
    place.run(position, other.id);
  });
}

export function deleteApp(db, id) {
  db.prepare('DELETE FROM apps WHERE id = ?').run(id);
}
