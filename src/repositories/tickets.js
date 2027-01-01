import { transaction } from '../db/database.js';

const IDLE_TIME = 10 * 60_000;
const REMINDER_TIME = 5 * 60_000;
export const PAGE_SIZE = 10;

const TICKETS = `
  SELECT tickets.*, customer.first_name, customer.username, handler.first_name AS handler_name,
    last.kind AS last_kind, last.text AS last_text, last.created_at AS last_at
  FROM tickets
  JOIN users AS customer ON customer.telegram_id = tickets.user_id
  LEFT JOIN users AS handler ON handler.telegram_id = tickets.handler_id
  LEFT JOIN ticket_messages AS last
    ON last.id = (SELECT max(id) FROM ticket_messages WHERE ticket_id = tickets.id)`;

// A ticket without messages is a customer who only pressed the button, so staff do not see it.
const LISTS = {
  waiting: "tickets.status = 'OPEN' AND tickets.handler_id IS NULL AND last.id IS NOT NULL",
  handled: "tickets.status = 'OPEN' AND tickets.handler_id IS NOT NULL",
  closed: "tickets.status = 'CLOSED' AND last.id IS NOT NULL",
};

const now = () => new Date().toISOString();
const ago = (time) => new Date(Date.now() - time).toISOString();

export const getTicket = (db, id) => db.prepare(`${TICKETS} WHERE tickets.id = ?`).get(id);
export const getOpenTicket = (db, userId) =>
  db.prepare("SELECT * FROM tickets WHERE user_id = ? AND status = 'OPEN'").get(userId);

export const listTickets = (db, list, page = 0) =>
  db
    .prepare(`${TICKETS} WHERE ${LISTS[list]} ORDER BY last.id DESC LIMIT ? OFFSET ?`)
    .all(PAGE_SIZE, page * PAGE_SIZE);
export const countTickets = (db, list) =>
  db.prepare(`SELECT count(*) AS count FROM (${TICKETS} WHERE ${LISTS[list]})`).get().count;

// Returns false if the customer already has an open ticket.
export const openTicket = (db, userId) =>
  db
    .prepare("INSERT INTO tickets (user_id, created_at) VALUES (?, ?) ON CONFLICT (user_id) WHERE status = 'OPEN' DO NOTHING")
    .run(userId, now()).changes > 0;

// Free tickets and your own can be claimed. Claiming your own again only resets the idle timer.
export const claimTicket = (db, id, staffId) =>
  db
    .prepare(
      `UPDATE tickets SET handler_id = ?1, handler_active_at = ?2
       WHERE id = ?3 AND status = 'OPEN' AND (handler_id IS NULL OR handler_id = ?1)`,
    )
    .run(staffId, now(), id).changes > 0;

export const touchTicket = (db, id, staffId) =>
  db.prepare('UPDATE tickets SET handler_active_at = ? WHERE id = ? AND handler_id = ?').run(now(), id, staffId);

export const releaseTicket = (db, id, staffId) =>
  db.prepare('UPDATE tickets SET handler_id = NULL WHERE id = ? AND handler_id = ?').run(id, staffId).changes > 0;

export const closeTicket = (db, id, staffId) =>
  db
    .prepare(
      `UPDATE tickets SET status = 'CLOSED', closed_at = ?1, closed_by = ?2, handler_id = NULL, waiting_since = NULL
       WHERE id = ?3 AND status = 'OPEN' AND (handler_id IS NULL OR handler_id = ?2)`,
    )
    .run(now(), staffId, id).changes > 0;

// Frees tickets whose handler did nothing for 10 minutes. Returns { id, staffId } for each one.
export function releaseIdleTickets(db) {
  return transaction(db, () => {
    const idle = db
      .prepare("SELECT id, handler_id AS staffId FROM tickets WHERE status = 'OPEN' AND handler_active_at <= ? AND handler_id IS NOT NULL")
      .all(ago(IDLE_TIME));
    for (const { id, staffId } of idle) releaseTicket(db, id, staffId);
    return idle;
  });
}

// waiting_since is when the oldest unanswered customer message came. An answer clears it.
export function addTicketMessage(db, ticketId, { senderId, fromStaff, kind, text, chatId, messageId }) {
  transaction(db, () => {
    db.prepare(
      `INSERT INTO ticket_messages (ticket_id, sender_id, from_staff, kind, text, chat_id, message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(ticketId, senderId, fromStaff ? 1 : 0, kind, text ?? null, chatId, messageId, now());
    db.prepare('UPDATE tickets SET waiting_since = CASE WHEN ? THEN NULL ELSE coalesce(waiting_since, ?) END WHERE id = ?').run(
      fromStaff ? 1 : 0,
      now(),
      ticketId,
    );
  });
}

export const listTicketMessages = (db, ticketId, page) =>
  db
    .prepare(
      `SELECT ticket_messages.*, users.first_name FROM ticket_messages JOIN users ON users.telegram_id = sender_id
       WHERE ticket_id = ? ORDER BY id LIMIT ? OFFSET ?`,
    )
    .all(ticketId, PAGE_SIZE, page * PAGE_SIZE);
export const countTicketMessages = (db, ticketId) =>
  db.prepare('SELECT count(*) AS count FROM ticket_messages WHERE ticket_id = ?').get(ticketId).count;

// Messages in staff chats that belong to a ticket, so a reply to one of them reaches the right customer.
export function saveCopy(db, ticketId, chatId, messageId, isCard = false) {
  db.prepare(
    `INSERT INTO ticket_copies (chat_id, message_id, ticket_id, is_card) VALUES (?, ?, ?, ?)
     ON CONFLICT (chat_id, message_id) DO UPDATE SET ticket_id = excluded.ticket_id, is_card = excluded.is_card`,
  ).run(chatId, messageId, ticketId, isCard ? 1 : 0);
}

export const findTicketByCopy = (db, chatId, messageId) =>
  db.prepare('SELECT ticket_id FROM ticket_copies WHERE chat_id = ? AND message_id = ?').get(chatId, messageId)?.ticket_id;

// Only the newest card in each chat is kept up to date.
export const listCards = (db, ticketId) =>
  db
    .prepare(
      `SELECT chat_id, max(message_id) AS message_id FROM ticket_copies
       WHERE ticket_id = ? AND is_card = 1 GROUP BY chat_id`,
    )
    .all(ticketId);

export const listUnansweredTickets = (db) =>
  db
    .prepare(`${TICKETS} WHERE tickets.status = 'OPEN' AND tickets.waiting_since <= ? ORDER BY tickets.waiting_since`)
    .all(ago(REMINDER_TIME));
