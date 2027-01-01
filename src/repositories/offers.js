import { transaction } from '../db/database.js';

// An offer is a promotion from CLAUDE.md. "Promotion" in this code means a salesman getting a new level.

const FOREVER = '9999';
const now = () => new Date().toISOString();

const withPlans = (db, offer) =>
  offer && {
    ...offer,
    planIds: db.prepare('SELECT plan_id FROM offer_plans WHERE offer_id = ?').all(offer.id).map((row) => row.plan_id),
  };

// Without a start date, an offer begins when it is switched on. ISO dates compare correctly as text.
const startOf = (offer) => offer.starts_at ?? offer.enabled_at ?? now();
const endOf = (offer) => offer.ends_at ?? FOREVER;

export function offerState(offer) {
  if (!offer.enabled_at) return 'OFF';
  if (endOf(offer) <= now()) return 'ENDED';
  return startOf(offer) > now() ? 'SCHEDULED' : 'ACTIVE';
}

export const getOffer = (db, id) => withPlans(db, db.prepare('SELECT * FROM offers WHERE id = ?').get(id));
export const listOffers = (db) => db.prepare('SELECT * FROM offers ORDER BY id DESC LIMIT 20').all();

export const getActiveOffer = (db) =>
  withPlans(
    db,
    db
      .prepare('SELECT * FROM offers WHERE enabled_at IS NOT NULL')
      .all()
      .find((offer) => offerState(offer) === 'ACTIVE'),
  );

export const addOffer = (db, percent) =>
  db.prepare('INSERT INTO offers (percent, created_at) VALUES (?, ?) RETURNING *').get(percent, now());

// field is one of name, percent, starts_at, ends_at. Changes nothing while the offer is on.
export const setOfferField = (db, id, field, value) =>
  db.prepare(`UPDATE offers SET ${field} = ? WHERE id = ? AND enabled_at IS NULL`).run(value, id).changes > 0;

export const setAllPlans = (db, id) =>
  transaction(db, () => {
    db.prepare('UPDATE offers SET all_plans = 1 WHERE id = ? AND enabled_at IS NULL').run(id);
    db.prepare('DELETE FROM offer_plans WHERE offer_id = ?').run(id);
  });

// Adds the plan, or removes it if it was already chosen.
export const togglePlan = (db, id, planId) =>
  transaction(db, () => {
    db.prepare('UPDATE offers SET all_plans = 0 WHERE id = ? AND enabled_at IS NULL').run(id);
    const removed = db.prepare('DELETE FROM offer_plans WHERE offer_id = ? AND plan_id = ?').run(id, planId).changes;
    if (!removed) db.prepare('INSERT INTO offer_plans (offer_id, plan_id) VALUES (?, ?)').run(id, planId);
  });

// Returns null when it is switched on, otherwise why not: { reason, other }.
export function enableOffer(db, id) {
  return transaction(db, () => {
    const offer = getOffer(db, id);
    if (offer.enabled_at) return null;
    if (endOf(offer) <= now() || endOf(offer) <= startOf(offer)) return { reason: 'dates' };
    if (!offer.all_plans && !offer.planIds.length) return { reason: 'plans' };

    // Only one offer may be active at any moment, now or later.
    const other = db
      .prepare('SELECT * FROM offers WHERE enabled_at IS NOT NULL')
      .all()
      .find((item) => offerState(item) !== 'ENDED' && startOf(offer) < endOf(item) && startOf(item) < endOf(offer));
    if (other) return { reason: 'overlap', other };

    db.prepare('UPDATE offers SET enabled_at = ? WHERE id = ?').run(now(), id);
    return null;
  });
}

export const disableOffer = (db, id) =>
  db.prepare('UPDATE offers SET enabled_at = NULL WHERE id = ? AND enabled_at IS NOT NULL').run(id).changes > 0;

export const deleteOffer = (db, id) =>
  db.prepare('DELETE FROM offers WHERE id = ? AND enabled_at IS NULL').run(id).changes > 0;
