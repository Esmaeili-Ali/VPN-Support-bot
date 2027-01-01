import { Composer, GrammyError, InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { audit } from '../repositories/audit.js';
import { canSendReceipt } from '../repositories/orders.js';
import {
  addTicketMessage,
  claimTicket,
  closeTicket,
  countTickets,
  findTicketByCopy,
  getOpenTicket,
  getTicket,
  listTicketMessages,
  listTickets,
  openTicket,
  PAGE_SIZE,
  releaseTicket,
  saveCopy,
  touchTicket,
} from '../repositories/tickets.js';
import { setSupportMuted } from '../repositories/users.js';
import { forwardToStaff, historyView, preview, refreshCards, ticketView } from '../services/support.js';
import { alert, answer, edit, RLM, send, userLabel } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';
import { buttons, onButton } from './menu.js';

const LIST_TITLES = { waiting: 'منتظر پاسخ‌دهنده', handled: 'در حال پاسخ', closed: 'بسته‌شده' };
// animation comes before document because Telegram sends both for a GIF.
const KINDS = ['text', 'photo', 'video', 'voice', 'animation', 'document', 'audio', 'video_note', 'sticker'];

const isStaff = (ctx) => ctx.user.role !== 'customer';
const today = () => iranTime(new Date()).date;

const messageData = (ctx, fromStaff) => ({
  senderId: ctx.from.id,
  fromStaff,
  kind: KINDS.find((kind) => ctx.message[kind]),
  text: ctx.message.text ?? ctx.message.caption,
  chatId: ctx.chat.id,
  messageId: ctx.message.message_id,
});

// The staff side. Runs before every other text handler, so a reply to a customer always reaches that customer.
export function createSupportDesk(db) {
  const desk = new Composer();
  const staff = desk.filter(isStaff);

  function deskScreen(ctx) {
    const counts = Object.fromEntries(Object.keys(LIST_TITLES).map((list) => [list, countTickets(db, list)]));
    const muted = ctx.user.support_muted_on === today();
    const keyboard = new InlineKeyboard();
    for (const [list, title] of Object.entries(LIST_TITLES)) {
      keyboard.text(`${title} (${counts[list]})`, `support:list:${list}:0`).row();
    }
    keyboard.text(muted ? 'روشن کردن یادآوری' : 'امروز یادآوری نکن', muted ? 'support:unmute' : 'support:mute');
    keyboard.row().text('بازگشت', 'admin:panel');
    return [`پشتیبانی\n\nگفتگوهای باز: ${counts.waiting + counts.handled}`, keyboard];
  }

  onButton(staff, buttons.support, (ctx) => send(ctx, ...deskScreen(ctx)));
  staff.callbackQuery('support:desk', (ctx) => edit(ctx, ...deskScreen(ctx)));

  staff.callbackQuery(/^support:list:(waiting|handled|closed):(\d+)$/, async (ctx) => {
    const list = ctx.match[1];
    const page = Number(ctx.match[2]);
    const keyboard = new InlineKeyboard();
    for (const ticket of listTickets(db, list, page)) {
      const parts = [ticket.id, userLabel(ticket), ticket.handler_name];
      if (ticket.last_at) parts.push(iranTime(ticket.last_at).time, preview(ticket.last_kind, ticket.last_text, 20));
      keyboard.text(RLM + parts.filter(Boolean).join(' | '), `support:view:${ticket.id}`).row();
    }
    if (page > 0) keyboard.text('قبلی', `support:list:${list}:${page - 1}`);
    if (countTickets(db, list) > (page + 1) * PAGE_SIZE) keyboard.text('بعدی', `support:list:${list}:${page + 1}`);
    await edit(ctx, `${LIST_TITLES[list]}:`, keyboard.row().text('بازگشت', 'support:desk'));
  });

  staff.callbackQuery(/^support:(mute|unmute)$/, async (ctx) => {
    const mute = ctx.match[1] === 'mute';
    setSupportMuted(db, ctx.from.id, mute ? today() : null);
    await alert(ctx, mute ? 'تا آخر امروز یادآوری پشتیبانی نمی‌گیرید.' : 'یادآوری پشتیبانی روشن شد.');
  });

  // Shows the ticket in the pressed message, which then becomes this chat's newest card.
  async function showTicket(ctx, id) {
    touchTicket(db, id, ctx.from.id);
    saveCopy(db, id, ctx.chat.id, ctx.callbackQuery.message.message_id, true);
    await edit(ctx, ...ticketView(getTicket(db, id), ctx.from.id));
  }

  // Handles support:<action>:<id>[:<page>] after checking that the ticket exists.
  function on(action, handler) {
    staff.callbackQuery(new RegExp(`^support:${action}:(\\d+)(?::(\\d+))?$`), async (ctx) => {
      const ticket = getTicket(db, Number(ctx.match[1]));
      if (!ticket) return alert(ctx, 'این گفتگو پیدا نشد.');
      await handler(ctx, ticket, Number(ctx.match[2] ?? 0));
    });
  }

  const unavailable = (id) => {
    const { status, handler_name: name } = getTicket(db, id);
    return status === 'CLOSED' ? 'این گفتگو بسته شده است.' : `این گفتگو در دست ${name} است.`;
  };

  function claim(ctx, ticket) {
    if (!claimTicket(db, ticket.id, ctx.from.id)) return false;
    if (!ticket.handler_id) audit(db, ctx.from.id, 'ticket_claimed', `ticket:${ticket.id}`, null, String(ctx.from.id));
    return true;
  }

  on('view', (ctx, { id }) => showTicket(ctx, id));
  on('claim', async (ctx, ticket) => {
    if (!claim(ctx, ticket)) return alert(ctx, unavailable(ticket.id));
    await showTicket(ctx, ticket.id);
    await refreshCards(db, ctx.api, ticket.id);
  });
  on('release', async (ctx, { id }) => {
    if (!releaseTicket(db, id, ctx.from.id)) return alert(ctx, 'این گفتگو در دست شما نیست.');
    audit(db, ctx.from.id, 'ticket_released', `ticket:${id}`, String(ctx.from.id), null);
    await showTicket(ctx, id);
    await refreshCards(db, ctx.api, id);
  });
  on('close', async (ctx, ticket) => {
    if (!closeTicket(db, ticket.id, ctx.from.id)) return alert(ctx, unavailable(ticket.id));
    audit(db, ctx.from.id, 'ticket_closed', `ticket:${ticket.id}`, 'OPEN', 'CLOSED');
    await showTicket(ctx, ticket.id);
    await refreshCards(db, ctx.api, ticket.id);
    await ctx.api
      .sendMessage(ticket.user_id, 'گفتگوی شما با پشتیبانی بسته شد. اگر سوال دیگری دارید، دوباره «پشتیبانی» را بزنید.')
      .catch((error) => logError(error, { job: 'ticket-close', ticket: ticket.id }));
  });
  on('history', async (ctx, { id }, page) => {
    touchTicket(db, id, ctx.from.id);
    await edit(ctx, ...historyView(db, id, page));
  });
  on('full', async (ctx, { id }, page) => {
    touchTicket(db, id, ctx.from.id);
    await answer(ctx);
    let missing = 0;
    for (const message of listTicketMessages(db, id, page)) {
      try {
        const copy = await ctx.api.copyMessage(ctx.chat.id, message.chat_id, message.message_id);
        saveCopy(db, id, ctx.chat.id, copy.message_id);
      } catch (error) {
        if (!(error instanceof GrammyError)) throw error;
        missing += 1;
      }
    }
    if (missing) await ctx.reply(`${missing} پیام دیگر در تلگرام در دسترس نیست.`);
  });

  staff.on('message').filter(
    (ctx) => ctx.message.reply_to_message && !ctx.message.text?.startsWith('/'),
    async (ctx, next) => {
      const ticket = getTicket(db, findTicketByCopy(db, ctx.chat.id, ctx.message.reply_to_message.message_id) ?? 0);
      if (!ticket) return next();
      const data = messageData(ctx, true);
      if (!data.kind) return ctx.reply('این نوع پیام را نمی‌توان فرستاد.');
      if (!claim(ctx, ticket)) return ctx.reply(`${unavailable(ticket.id)} پیام شما فرستاده نشد.`);

      try {
        await ctx.api.copyMessage(ticket.user_id, ctx.chat.id, ctx.message.message_id);
      } catch (error) {
        logError(error, { job: 'ticket-reply', ticket: ticket.id });
        return ctx.reply('پیام به مشتری نرسید. شاید ربات را بسته باشد. اگر مشکل از اینترنت است، دوباره بفرستید.');
      }
      addTicketMessage(db, ticket.id, data);
      saveCopy(db, ticket.id, ctx.chat.id, ctx.message.message_id);
      if (!ticket.handler_id) await refreshCards(db, ctx.api, ticket.id);
      await ctx.reply('برای مشتری فرستاده شد ✅');
    },
  );

  return desk;
}

// The customer side. Runs after the menu and shop, so their buttons are never taken for a support message.
export function createSupportChat(db) {
  const chat = new Composer();
  const customer = chat.filter((ctx) => !isStaff(ctx));

  onButton(customer, buttons.support, (ctx) =>
    send(
      ctx,
      openTicket(db, ctx.from.id)
        ? 'پیام خود را بنویسید و بفرستید. عکس، ویدیو، صدا و فایل هم می‌توانید بفرستید.'
        : 'گفتگوی شما با پشتیبانی باز است. پیام خود را همین‌جا بفرستید.',
    ),
  );

  customer.on(['message:text', 'message:file'], async (ctx, next) => {
    const ticket = getOpenTicket(db, ctx.from.id);
    const isReceipt = ctx.message.photo && canSendReceipt(db, ctx.from.id, new Date(ctx.message.date * 1000));
    if (!ticket || isReceipt || ctx.message.text?.startsWith('/')) return next();

    addTicketMessage(db, ticket.id, messageData(ctx, false));
    if (!ticket.waiting_since) await ctx.reply('پیام شما به پشتیبانی رسید. پاسخ را همین‌جا می‌گیرید.');
    await forwardToStaff(db, ctx.api, ticket, ctx.chat.id, ctx.message.message_id);
  });

  return chat;
}
