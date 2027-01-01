import { transaction } from '../db/database.js';
import { discountedPrice } from '../utils/money.js';
import { iranTime } from '../utils/time.js';
import { saveSoldUrl } from './sold-urls.js';

const PAYMENT_TIME = 30 * 60 * 1000;

// Returns the order that blocks a new one: a receipt waiting for review, or an unpaid order for the same plan.
// Otherwise creates a new order, which replaces any other unpaid one.
export function createOrder(db, { userId, plan, discount, card }) {
  return transaction(db, () => {
    const now = new Date();
    const waiting = db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'RECEIPT_SUBMITTED'").get(userId);
    if (waiting) return waiting;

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
           (tracking_number, user_id, plan_id, service, plan, original_price, discount_percent, price,
            card_number, card_holder, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        prefix + String(count + 1).padStart(4, '0'),
        userId,
        plan.id,
        plan.service_name,
        plan.name,
        plan.price,
        discount,
        discountedPrice(plan.price, discount),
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

export const getLatestOrder = (db, userId) =>
  db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);

export const getLastPurchase = (db, userId) =>
  db
    .prepare(
      `SELECT orders.*, sold_urls.url FROM orders JOIN sold_urls ON sold_urls.id = orders.sold_url_id
       WHERE orders.user_id = ? AND status = 'COMPLETED' ORDER BY delivered_at DESC, orders.id DESC LIMIT 1`,
    )
    .get(userId);

export const getOrder = (db, id) =>
  db
    .prepare(
      `SELECT orders.*, sold_urls.url, customer.first_name, customer.username, reviewer.first_name AS reviewer_name
       FROM orders
       JOIN users AS customer ON customer.telegram_id = orders.user_id
       LEFT JOIN users AS reviewer ON reviewer.telegram_id = orders.reviewed_by
       LEFT JOIN sold_urls ON sold_urls.id = orders.sold_url_id
       WHERE orders.id = ?`,
    )
    .get(id);

export function canSendReceipt(db, userId, sentAt) {
  const order = getLatestOrder(db, userId);
  return ['AWAITING_RECEIPT', 'EXPIRED'].includes(order?.status) && order.expires_at > sentAt.toISOString();
}

// Also takes back an expired order if the photo was sent before the deadline. Returns undefined if not accepted.
export function acceptReceipt(db, userId, fileId, sentAt) {
  return db
    .prepare(
      `UPDATE orders SET status = 'RECEIPT_SUBMITTED', receipt_file_id = ?, receipt_at = ?
       WHERE id = (SELECT max(id) FROM orders WHERE user_id = ?)
         AND status IN ('AWAITING_RECEIPT', 'EXPIRED') AND expires_at > ?
       RETURNING *`,
    )
    .get(fileId, new Date().toISOString(), userId, sentAt.toISOString());
}

// Approves and assigns one URL in the same transaction. Returns undefined if the receipt was already reviewed.
export function approveOrder(db, id, reviewerId) {
  return transaction(db, () => {
    const now = new Date().toISOString();
    const order = db
      .prepare(
        `UPDATE orders SET status = 'APPROVED_OUT_OF_STOCK', reviewed_by = ?, reviewed_at = ?
         WHERE id = ? AND status = 'RECEIPT_SUBMITTED' RETURNING *`,
      )
      .get(reviewerId, now, id);
    if (!order) return undefined;

    const unsold = db
      .prepare('DELETE FROM unsold_urls WHERE id = (SELECT min(id) FROM unsold_urls WHERE plan_id = ?) RETURNING url')
      .get(order.plan_id);
    if (!unsold) return order;

    const sold = saveSoldUrl(db, { ...order, url: unsold.url, userId: order.user_id });
    return db
      .prepare(
        `UPDATE orders SET status = 'APPROVED_PENDING_DELIVERY', sold_url_id = ?, next_delivery_at = ?
         WHERE id = ? RETURNING *`,
      )
      .get(sold.id, now, id);
  });
}

export function rejectOrder(db, id, reviewerId, reason) {
  return db
    .prepare(
      `UPDATE orders SET status = 'REJECTED', reviewed_by = ?, reviewed_at = ?, reject_reason = ?
       WHERE id = ? AND status = 'RECEIPT_SUBMITTED' RETURNING *`,
    )
    .get(reviewerId, new Date().toISOString(), reason, id);
}

// Returns orders to deliver now and moves their next try forward: 1, 2, 4 ... up to 64 minutes.
export function claimDueDeliveries(db) {
  const now = new Date().toISOString();
  return db
    .prepare(
      `UPDATE orders SET delivery_attempts = delivery_attempts + 1,
         next_delivery_at =
           strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+' || (1 << min(delivery_attempts, 6)) || ' minutes')
       WHERE status = 'APPROVED_PENDING_DELIVERY' AND next_delivery_at <= ? RETURNING id`,
    )
    .all(now, now);
}

export function markDelivered(db, id) {
  db.prepare("UPDATE orders SET status = 'COMPLETED', delivered_at = ? WHERE id = ?").run(new Date().toISOString(), id);
}

export function addReceiptMessage(db, orderId, chatId, messageId) {
  db.prepare('INSERT INTO receipt_messages (order_id, chat_id, message_id) VALUES (?, ?, ?)').run(orderId, chatId, messageId);
}

export const listReceiptMessages = (db, orderId) =>
  db.prepare('SELECT chat_id, message_id FROM receipt_messages WHERE order_id = ?').all(orderId);

// The oldest ten are enough for one look. Reviewing them brings up the next ones.
export const listWaitingReceipts = (db) =>
  db.prepare("SELECT id FROM orders WHERE status = 'RECEIPT_SUBMITTED' ORDER BY receipt_at LIMIT 10").all();

export const countWaitingReceipts = (db) =>
  db.prepare("SELECT count(*) AS count FROM orders WHERE status = 'RECEIPT_SUBMITTED'").get().count;

// Waits a minute, so it never competes with the first attempt.
export const listUnannouncedReceipts = (db) =>
  db
    .prepare(
      `SELECT id FROM orders WHERE status = 'RECEIPT_SUBMITTED' AND receipt_at <= ?
         AND NOT EXISTS (SELECT 1 FROM receipt_messages WHERE order_id = orders.id)`,
    )
    .all(new Date(Date.now() - 60_000).toISOString());
