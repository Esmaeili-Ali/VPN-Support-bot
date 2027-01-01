import { transaction } from '../db/database.js';
import { iranTime } from '../utils/time.js';

const PAYMENT_TIME = 30 * 60 * 1000;

// Returns the customer's unpaid order if it is for the same plan, otherwise replaces it with a new one.
export function createOrder(db, { userId, plan, card }) {
  return transaction(db, () => {
    const now = new Date();
    const open = db
      .prepare(`SELECT * FROM orders WHERE user_id = ? AND status = 'AWAITING_RECEIPT' AND expires_at > ?`)
      .get(userId, now.toISOString());
    if (open?.plan_id === plan.id) return open;

    db.prepare(
      `UPDATE orders SET status = CASE WHEN expires_at > ? THEN 'REPLACED' ELSE 'EXPIRED' END
       WHERE user_id = ? AND status = 'AWAITING_RECEIPT'`,
    ).run(now.toISOString(), userId);

    // Orders are never deleted, so counting today's orders gives the next number.
    const prefix = `LOT-${iranTime(now).date.replaceAll('-', '')}-`;
    const { count } = db
      .prepare('SELECT count(*) AS count FROM orders WHERE tracking_number GLOB ?')
      .get(`${prefix}*`);

    return db
      .prepare(
        `INSERT INTO orders
           (tracking_number, user_id, plan_id, service, plan, price, card_number, card_holder, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        prefix + String(count + 1).padStart(4, '0'),
        userId,
        plan.id,
        plan.service_name,
        plan.name,
        plan.price,
        card.number,
        card.holder,
        now.toISOString(),
        new Date(now.getTime() + PAYMENT_TIME).toISOString(),
      );
  });
}

// Marks overdue unpaid orders as expired and returns only the ones it changed.
export function expireDueOrders(db) {
  return db
    .prepare(
      `UPDATE orders SET status = 'EXPIRED' WHERE status = 'AWAITING_RECEIPT' AND expires_at <= ? RETURNING *`,
    )
    .all(new Date().toISOString());
}
