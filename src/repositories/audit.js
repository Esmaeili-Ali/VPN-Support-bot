export function audit(db, actorId, action, target, oldValue, newValue) {
  db.prepare('INSERT INTO audit_log (actor_id, action, target, old_value, new_value) VALUES (?, ?, ?, ?, ?)').run(
    actorId,
    action,
    target,
    oldValue,
    newValue,
  );
}
