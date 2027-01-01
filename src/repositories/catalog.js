import { transaction } from '../db/database.js';

// available: switched on by staff. in_stock: a customer can really buy it now.
const SERVICES = `
  SELECT services.*,
    (SELECT count(*) FROM plans WHERE service_id = services.id) AS plan_count,
    (SELECT count(*) FROM unsold_urls JOIN plans ON plans.id = plan_id WHERE service_id = services.id) AS stock,
    services.available AND EXISTS (
      SELECT 1 FROM plans JOIN unsold_urls ON plan_id = plans.id WHERE service_id = services.id AND plans.available
    ) AS in_stock
  FROM services`;

const PLANS = `
  SELECT plans.*, services.name AS service_name, services.available AS service_available,
    (SELECT count(*) FROM unsold_urls WHERE plan_id = plans.id) AS stock,
    plans.available AND services.available
      AND EXISTS (SELECT 1 FROM unsold_urls WHERE plan_id = plans.id) AS in_stock
  FROM plans JOIN services ON services.id = service_id`;

const changed = (db, sql, ...values) => db.prepare(sql).run(...values).changes > 0;

export const listServices = (db) => db.prepare(`${SERVICES} ORDER BY id`).all();
export const getService = (db, id) => db.prepare(`${SERVICES} WHERE id = ?`).get(id);
export const listPlans = (db, serviceId) =>
  db.prepare(`${PLANS} WHERE service_id = ? ORDER BY price, plans.id`).all(serviceId);
export const getPlan = (db, id) => db.prepare(`${PLANS} WHERE plans.id = ?`).get(id);

// Adding and renaming return false when the name is already taken.
export const addService = (db, name) => changed(db, 'INSERT OR IGNORE INTO services (name) VALUES (?)', name);
export const renameService = (db, id, name) =>
  changed(db, 'UPDATE OR IGNORE services SET name = ? WHERE id = ?', name, id);
export const addPlan = (db, serviceId, name, price) =>
  changed(db, 'INSERT OR IGNORE INTO plans (service_id, name, price) VALUES (?, ?, ?)', serviceId, name, price);
export const renamePlan = (db, id, name) => changed(db, 'UPDATE OR IGNORE plans SET name = ? WHERE id = ?', name, id);

export const setPlanPrice = (db, id, price) => changed(db, 'UPDATE plans SET price = ? WHERE id = ?', price, id);
export const setServiceAvailable = (db, id, available) =>
  changed(db, 'UPDATE services SET available = ? WHERE id = ?', available, id);
export const setSalesmanDiscount = (db, id, on) =>
  changed(db, 'UPDATE plans SET salesman_discount = ? WHERE id = ?', on, id);
export const setPlanAvailable = (db, id, available) =>
  changed(db, 'UPDATE plans SET available = ? WHERE id = ?', available, id);

// Both also delete the unsold URLs underneath. Sold records live in sold_urls and stay.
export const deleteService = (db, id) => changed(db, 'DELETE FROM services WHERE id = ?', id);
export const deletePlan = (db, id) => changed(db, 'DELETE FROM plans WHERE id = ?', id);

// Skips URLs that are already in stock or were ever sold, and returns how many were added.
export function addUrls(db, planId, urls) {
  return transaction(db, () => {
    const added = db
      .prepare(
        `INSERT INTO unsold_urls (plan_id, url)
         SELECT ?, value FROM json_each(?) WHERE value NOT IN (SELECT url FROM sold_urls)
         ON CONFLICT (url) DO NOTHING`,
      )
      .run(planId, JSON.stringify(urls)).changes;
    if (added) {
      db.prepare('UPDATE plans SET stock_baseline = (SELECT count(*) FROM unsold_urls WHERE plan_id = ?1) WHERE id = ?1').run(planId);
    }
    return added;
  });
}

// Removes the oldest unsold URL of the plan and returns it, or undefined if there is none.
// Call it inside a transaction that also saves the sale.
export const takeUnsoldUrl = (db, planId) =>
  db
    .prepare('DELETE FROM unsold_urls WHERE id = (SELECT min(id) FROM unsold_urls WHERE plan_id = ?) RETURNING url')
    .get(planId)?.url;
