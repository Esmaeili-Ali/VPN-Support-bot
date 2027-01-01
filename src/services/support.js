import { InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { audit } from '../repositories/audit.js';
import { getSetting, saveSetting } from '../repositories/settings.js';
import {
  countTicketMessages,
  getTicket,
  listCards,
  listTicketMessages,
  listUnansweredTickets,
  PAGE_SIZE,
  releaseIdleTickets,
  saveCopy,
} from '../repositories/tickets.js';
import { listStaff } from '../repositories/users.js';
import { RLM, userLabel } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';

const REMINDER_INTERVAL = 5 * 60_000;
const KINDS = {
  photo: 'عکس',
  video: 'ویدیو',
  voice: 'پیام صوتی',
  animation: 'گیف',
  document: 'فایل',
  audio: 'فایل صوتی',
  video_note: 'ویدیوی گرد',
  sticker: 'استیکر',
};

const failed = (job, ticketId) => (error) => logError(error, { job, ticket: ticketId });
const today = () => iranTime(new Date()).date;

export function preview(kind, text, length) {
  const short = text?.length > length ? `${text.slice(0, length)}…` : text;
  return [KINDS[kind] && `[${KINDS[kind]}]`, short].filter(Boolean).join(' ');
}

// Returns [text, keyboard] with the buttons this staff member can use.
export function ticketView(ticket, staffId) {
  const mine = ticket.handler_id === staffId;
  let status = 'منتظر پاسخ‌دهنده';
  if (ticket.status === 'CLOSED') status = 'بسته شده';
  else if (mine) status = 'در دست شما';
  else if (ticket.handler_id) status = `در دست ${ticket.handler_name}`;

  const lines = [`گفتگوی شماره ${ticket.id}`, `مشتری: ${userLabel(ticket)}`, `آیدی: ${ticket.user_id}`, `وضعیت: ${status}`];
  if (ticket.last_at) {
    const { persianDate, time } = iranTime(ticket.last_at);
    lines.push('', `آخرین پیام (${persianDate} ساعت ${time}):`, preview(ticket.last_kind, ticket.last_text, 200));
  }
  if (mine) lines.push('', 'برای پاسخ، روی یکی از پیام‌های این گفتگو ریپلای کنید.');

  const keyboard = new InlineKeyboard();
  if (ticket.status === 'OPEN' && !ticket.handler_id) keyboard.text('پاسخ می‌دهم', `support:claim:${ticket.id}`).primary();
  if (mine) keyboard.text('رها کردن', `support:release:${ticket.id}`);
  if (ticket.status === 'OPEN' && (mine || !ticket.handler_id)) keyboard.text('بستن', `support:close:${ticket.id}`).danger();
  keyboard.row().text('تاریخچه', `support:history:${ticket.id}:0`);
  return [lines.join('\n'), keyboard];
}

export function historyView(db, ticketId, page) {
  const messages = listTicketMessages(db, ticketId, page);
  const pages = Math.ceil(countTicketMessages(db, ticketId) / PAGE_SIZE);
  const lines = messages.map((message) => {
    const { persianDate, time } = iranTime(message.created_at);
    const sender = message.from_staff ? `پشتیبان ${message.first_name}` : 'مشتری';
    return `${sender} (${persianDate} ${time}):\n${preview(message.kind, message.text, 250)}`;
  });
  const keyboard = new InlineKeyboard();
  if (messages.length) keyboard.text('ارسال کامل پیام‌های این صفحه', `support:full:${ticketId}:${page}`).row();
  if (page > 0) keyboard.text('قبلی', `support:history:${ticketId}:${page - 1}`);
  if (page + 1 < pages) keyboard.text('بعدی', `support:history:${ticketId}:${page + 1}`);
  keyboard.row().text('بازگشت', `support:view:${ticketId}`);
  return [[`تاریخچه گفتگوی شماره ${ticketId}`, ...lines].join('\n\n'), keyboard];
}

// Shows who has the ticket on everyone's newest card.
export async function refreshCards(db, api, ticketId) {
  const ticket = getTicket(db, ticketId);
  for (const { chat_id: chatId, message_id: messageId } of listCards(db, ticketId)) {
    const [text, keyboard] = ticketView(ticket, chatId);
    await api.editMessageText(chatId, messageId, text, { reply_markup: keyboard }).catch((error) => {
      if (!error.description?.includes('message is not modified')) failed('ticket-card', ticketId)(error);
    });
  }
}

// A claimed ticket only bothers its handler. Otherwise all staff get the message, and a card if it is new.
export async function forwardToStaff(db, api, ticket, chatId, messageId) {
  const staff = ticket.handler_id ? [ticket.handler_id] : listStaff(db).map((user) => user.telegram_id);
  for (const staffId of staff) {
    try {
      const copy = await api.forwardMessage(staffId, chatId, messageId);
      saveCopy(db, ticket.id, staffId, copy.message_id);
      if (!ticket.handler_id && !ticket.waiting_since) {
        const [text, keyboard] = ticketView(getTicket(db, ticket.id), staffId);
        const card = await api.sendMessage(staffId, text, { reply_markup: keyboard });
        saveCopy(db, ticket.id, staffId, card.message_id, true);
      }
    } catch (error) {
      failed('ticket-forward', ticket.id)(error);
    }
  }
}

export async function releaseIdle(db, api) {
  for (const { id, staffId } of releaseIdleTickets(db)) {
    audit(db, staffId, 'ticket_auto_released', `ticket:${id}`, String(staffId), null);
    await refreshCards(db, api, id);
    await api
      .sendMessage(staffId, `گفتگوی شماره ${id} به خاطر 10 دقیقه بی‌فعالیتی رها شد و بقیه هم می‌توانند آن را بگیرند.`)
      .catch(failed('ticket-release', id));
  }
}

// One message with every ticket that has waited 5 minutes for an answer.
export async function remindStaff(db, api) {
  const tickets = listUnansweredTickets(db);
  if (!tickets.length || Date.now() - (getSetting(db, 'support_reminded_at') ?? 0) < REMINDER_INTERVAL) return;
  saveSetting(db, 'support_reminded_at', Date.now());

  const keyboard = new InlineKeyboard();
  for (const ticket of tickets.slice(0, PAGE_SIZE)) {
    const handler = ticket.handler_id ? ` | ${ticket.handler_name}` : '';
    keyboard
      .text(`${RLM}${ticket.id} | ${userLabel(ticket)} | از ${iranTime(ticket.waiting_since).time}${handler}`, `support:view:${ticket.id}`)
      .row();
  }
  keyboard.text('امروز یادآوری نکن', 'support:mute');
  for (const { telegram_id: staffId, support_muted_on: mutedOn } of listStaff(db)) {
    if (mutedOn === today()) continue;
    await api
      .sendMessage(staffId, `⏰ گفتگوهای بی‌پاسخ: ${tickets.length}`, { reply_markup: keyboard })
      .catch((error) => logError(error, { job: 'support-reminder' }));
  }
}
