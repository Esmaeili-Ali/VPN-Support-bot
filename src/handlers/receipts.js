import { Composer, InlineKeyboard } from 'grammy';
import {
  acceptReceipt,
  approveOrder,
  getLatestOrder,
  getOrder,
  listWaitingReceipts,
  rejectOrder,
} from '../repositories/orders.js';
import { setPendingStep } from '../repositories/users.js';
import {
  announceReceipt,
  deliverDueOrders,
  sendReceipt,
  tellOutOfStock,
  tellRejected,
  updateReceiptMessages,
} from '../services/receipts.js';
import { alert, answer, send } from '../utils/telegram.js';

const ALREADY_REVIEWED = 'این رسید قبلا بررسی شده است.';
const MAX_REASON = 500;

export function createReceipts(db) {
  const receipts = new Composer();
  const staff = receipts.filter((ctx) => ctx.user.role !== 'customer');

  staff.callbackQuery('review:list', async (ctx) => {
    const waiting = listWaitingReceipts(db);
    if (!waiting.length) return alert(ctx, 'رسیدی در انتظار بررسی نیست.');
    await answer(ctx);
    for (const { id } of waiting) await sendReceipt(db, ctx.api, ctx.chat.id, getOrder(db, id));
  });

  staff.callbackQuery(/^review:approve:(\d+)$/, async (ctx) => {
    const order = approveOrder(db, Number(ctx.match[1]), ctx.from.id);
    if (!order) return alert(ctx, ALREADY_REVIEWED);
    await answer(ctx);
    if (order.status === 'APPROVED_OUT_OF_STOCK') {
      await updateReceiptMessages(db, ctx.api, order.id);
      await tellOutOfStock(db, ctx.api, order.id);
    } else {
      await deliverDueOrders(db, ctx.api);
    }
  });

  staff.callbackQuery(/^review:reject:(\d+)$/, async (ctx) => {
    const order = getOrder(db, Number(ctx.match[1]));
    if (order?.status !== 'RECEIPT_SUBMITTED') return alert(ctx, ALREADY_REVIEWED);
    setPendingStep(db, ctx.from.id, `reject:${order.id}`);
    await send(
      ctx,
      `دلیل رد سفارش ${order.tracking_number} را بفرستید. این متن برای مشتری فرستاده می‌شود.`,
      new InlineKeyboard()
        .text('رد بدون دلیل', `review:reject_now:${order.id}`)
        .danger()
        .text('انصراف', 'review:cancel'),
    );
  });

  // Any button press already clears the pending step.
  staff.callbackQuery('review:cancel', (ctx) => send(ctx, 'رد کردن لغو شد. رسید هنوز در انتظار بررسی است.'));

  async function reject(ctx, orderId, reason) {
    const order = rejectOrder(db, orderId, ctx.from.id, reason);
    if (!order) return send(ctx, ALREADY_REVIEWED);
    await send(ctx, `سفارش ${order.tracking_number} رد شد.`);
    await tellRejected(db, ctx.api, order.id);
    await updateReceiptMessages(db, ctx.api, order.id);
  }

  staff.callbackQuery(/^review:reject_now:(\d+)$/, (ctx) => reject(ctx, Number(ctx.match[1]), null));

  staff.on('message').filter((ctx) => ctx.user.pending_step?.startsWith('reject:'), async (ctx) => {
    const { text } = ctx.message;
    if (!text || text.startsWith('/') || text.length > MAX_REASON) {
      setPendingStep(db, ctx.from.id, ctx.user.pending_step);
      return ctx.reply(`دلیل باید متن و حداکثر ${MAX_REASON} حرف باشد. دوباره بفرستید یا /cancel را بزنید.`);
    }
    await reject(ctx, Number(ctx.user.pending_step.split(':')[1]), text);
  });

  receipts.on('message:photo', async (ctx) => {
    // The time the customer sent it counts, so a receipt sent while the bot was off is still on time.
    const sentAt = new Date(ctx.message.date * 1000);
    const order = acceptReceipt(db, ctx.from.id, ctx.message.photo.at(-1).file_id, sentAt);
    if (order) {
      await ctx.reply(
        `رسید سفارش ${order.tracking_number} دریافت شد و در انتظار بررسی است.\n` +
          'فقط همین عکس بررسی می‌شود و عکس‌های بعدی در نظر گرفته نمی‌شوند.',
      );
      return announceReceipt(db, ctx.api, order.id);
    }

    const latest = getLatestOrder(db, ctx.from.id);
    if (latest?.status === 'RECEIPT_SUBMITTED') return;
    if (['AWAITING_RECEIPT', 'EXPIRED'].includes(latest?.status)) {
      return ctx.reply(
        `مهلت سفارش ${latest.tracking_number} تمام شده و این رسید ثبت نشد. لطفا دوباره سفارش دهید.\n` +
          'اگر پول را واریز کرده‌اید، قبل از پرداخت دوباره به پشتیبانی پیام دهید.',
      );
    }
    await ctx.reply('سفارش پرداخت‌نشده‌ای ندارید. اول از «خرید سرویس» یک پلن انتخاب کنید.');
  });

  receipts.on('message:document', async (ctx, next) => {
    if (getLatestOrder(db, ctx.from.id)?.status !== 'AWAITING_RECEIPT') return next();
    await ctx.reply('رسید را به صورت عکس بفرستید، نه فایل.');
  });

  return receipts;
}
