// Everything here counts delivered orders only. from is included, to is not. Both are ISO dates in UTC.
const DELIVERED = "status = 'COMPLETED' AND delivered_at >= ?1 AND delivered_at < ?2";

export const getSales = (db, from, to) =>
  db
    .prepare(
      `SELECT count(*) AS count, coalesce(sum(price), 0) AS revenue, coalesce(sum(original_price - price), 0) AS discounts
       FROM orders WHERE ${DELIVERED}`,
    )
    .get(from, to);

// Best-selling plan first.
export const getSalesByPlan = (db, from, to) =>
  db
    .prepare(
      `SELECT service, plan, count(*) AS count, sum(price) AS revenue FROM orders WHERE ${DELIVERED}
       GROUP BY service, plan ORDER BY count DESC, revenue DESC, service, plan`,
    )
    .all(from, to);

export const countNewUsers = (db, from, to) =>
  db.prepare('SELECT count(*) AS count FROM users WHERE joined_at >= ? AND joined_at < ?').get(from, to).count;

// Invited users whose first delivered order is in this period.
export const countNewReferrals = (db, from, to) =>
  db
    .prepare(
      `SELECT count(*) AS count FROM (
         SELECT min(delivered_at) AS first FROM orders JOIN users ON users.telegram_id = user_id
         WHERE status = 'COMPLETED' AND referred_by IS NOT NULL GROUP BY user_id
       ) WHERE first >= ? AND first < ?`,
    )
    .get(from, to).count;

export const countPromotions = (db, from, to) =>
  db
    .prepare("SELECT count(*) AS count FROM audit_log WHERE action = 'promotion_approved' AND created_at >= ? AND created_at < ?")
    .get(from, to).count;

export const getBestCustomer = (db, from, to) =>
  db
    .prepare(
      `SELECT users.*, sum(price) AS revenue FROM orders JOIN users ON users.telegram_id = user_id
       WHERE ${DELIVERED} GROUP BY user_id ORDER BY revenue DESC, user_id LIMIT 1`,
    )
    .get(from, to);

// The salesman whose directly invited customers paid the most.
export const getBestSalesman = (db, from, to) =>
  db
    .prepare(
      `SELECT salesman.*, sum(price) AS revenue FROM orders
       JOIN users AS buyer ON buyer.telegram_id = user_id
       JOIN users AS salesman ON salesman.telegram_id = buyer.referred_by
       WHERE ${DELIVERED} AND salesman.salesman_level > 0
       GROUP BY salesman.telegram_id ORDER BY revenue DESC, salesman.telegram_id LIMIT 1`,
    )
    .get(from, to);

// What is open right now, whatever the period.
export const getOpenWork = (db) =>
  db
    .prepare(
      `SELECT
         (SELECT count(*) FROM orders WHERE status = 'AWAITING_RECEIPT') AS unpaid,
         (SELECT count(*) FROM orders WHERE status = 'RECEIPT_SUBMITTED') AS receipts,
         (SELECT count(*) FROM orders WHERE status = 'APPROVED_PENDING_DELIVERY') AS undelivered,
         (SELECT count(*) FROM tickets WHERE status = 'OPEN'
            AND EXISTS (SELECT 1 FROM ticket_messages WHERE ticket_id = tickets.id)) AS tickets,
         (SELECT count(*) FROM users) AS users`,
    )
    .get();

// Plans that are switched on and had URLs. stock_baseline is the stock right after the last URLs were added.
const WATCHED = `
  SELECT plans.name, plans.stock_baseline, services.name AS service_name,
    (SELECT count(*) FROM unsold_urls WHERE plan_id = plans.id) AS stock
  FROM plans JOIN services ON services.id = service_id
  WHERE plans.available AND services.available AND plans.stock_baseline > 0`;

export const listLowPlans = (db) =>
  db.prepare(`SELECT * FROM (${WATCHED}) WHERE stock > 0 AND stock * 5 <= stock_baseline`).all();
export const listEmptyPlans = (db) => db.prepare(`SELECT * FROM (${WATCHED}) WHERE stock = 0`).all();
