import { InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import {
  addReceiptMessage,
  claimDueDeliveries,
  getOrder,
  listReceiptMessages,
  listUnannouncedReceipts,
  markDelivered,
} from '../repositories/orders.js';
import { listStaff } from '../repositories/users.js';
import { formatPrice } from '../utils/money.js';
import { iranTime } from '../utils/time.js';

const failed = (job, order) => (error) => logError(error, { job, order: order.tracking_number });

function reviewResult(order) {
  const by = `توسط ${order.reviewer_name ?? order.reviewed_by}`;
  switch (order.status) {
    case 'RECEIPT_SUBMITTED':
      return 'در انتظار بررسی';
    case 'REJECTED':
      return `❌ رد شد ${by}${order.reject_reason ? `\nدلیل: ${order.reject_reason.slice(0, 200)}` : ''}`;
    case 'COMPLETED':
      return `✅ تایید شد ${by} و لینک به مشتری رسید`;
    case 'APPROVED_OUT_OF_STOCK':
      return `⚠️ تایید شد ${by}، اما لینکی برای این پلن نمانده بود. پول باید دستی برگردانده شود`;
    default:
      return `✅ تایید شد ${by}، اما لینک هنوز به مشتری نرسیده است. ربات دوباره تلاش می‌کند`;
  }
}

function caption(order) {
  const { date, time } = iranTime(order.receipt_at);
  const username = order.username ? ` (@${order.username})` : '';
  return [
    `رسید سفارش ${order.tracking_number}`,
    `مشتری: ${order.first_name}${username}`,
    `آیدی: ${order.user_id}`,
    `سرویس: ${order.service}`,
    `پلن: ${order.plan}`,
    `مبلغ: ${formatPrice(order.price)}`,
    `زمان رسید: ${date} ساعت ${time}`,
    '',
    reviewResult(order),
  ].join('\n');
}

export async function sendReceipt(db, api, chatId, order) {
  const message = await api.sendPhoto(chatId, order.receipt_file_id, {
    caption: caption(order),
    reply_markup: new InlineKeyboard()
      .text('تایید', `review:approve:${order.id}`)
      .success()
      .text('رد', `review:reject:${order.id}`)
      .danger(),
  });
  addReceiptMessage(db, order.id, chatId, message.message_id);
}

export async function announceReceipt(db, api, orderId) {
  const order = getOrder(db, orderId);
  for (const { telegram_id: chatId } of listStaff(db)) {
    await sendReceipt(db, api, chatId, order).catch(failed('send-receipt', order));
  }
}

// Receipts that reached nobody, for example because the network was down.
export async function announceMissedReceipts(db, api) {
  for (const { id } of listUnannouncedReceipts(db)) await announceReceipt(db, api, id);
}

// Shows the current result on every staff copy of the receipt and removes the buttons.
export async function updateReceiptMessages(db, api, orderId) {
  const order = getOrder(db, orderId);
  for (const { chat_id: chatId, message_id: messageId } of listReceiptMessages(db, orderId)) {
    await api.editMessageCaption(chatId, messageId, { caption: caption(order) }).catch((error) => {
      if (!error.description?.includes('message is not modified')) failed('update-receipt', order)(error);
    });
  }
}

// The URL is already saved for this order, so a retry always sends the same one.
// If the bot dies between sending and markDelivered, the customer gets that same URL twice.
export async function deliverDueOrders(db, api) {
  for (const { id } of claimDueDeliveries(db)) {
    const order = getOrder(db, id);
    const text =
      `خرید شما تایید شد ✅\n\nشماره پیگیری: ${order.tracking_number}\nسرویس: ${order.service}\n` +
      `پلن: ${order.plan}\n\nلینک اشتراک شما (برای کپی، روی آن بزنید):\n${order.url}`;
    try {
      // "code" makes the URL copy on tap and stops Telegram from opening it for a preview.
      const entity = { type: 'code', offset: text.length - order.url.length, length: order.url.length };
      await api.sendMessage(order.user_id, text, { entities: [entity] });
      markDelivered(db, id);
    } catch (error) {
      failed('deliver', order)(error);
    }
    await updateReceiptMessages(db, api, id);
  }
}

export async function tellOutOfStock(db, api, orderId) {
  const order = getOrder(db, orderId);
  await api
    .sendMessage(
      order.user_id,
      `پرداخت سفارش ${order.tracking_number} تایید شد، اما پلن ${order.plan} تمام شده است.\n` +
        'برای برگشت پول، با همین شماره پیگیری به پشتیبانی پیام دهید.',
    )
    .catch(failed('out-of-stock', order));
  for (const { telegram_id: chatId } of listStaff(db)) {
    await api
      .sendMessage(
        chatId,
        `⚠️ لینک‌های پلن ${order.plan} از ${order.service} تمام شده است.\n` +
          `سفارش ${order.tracking_number} تایید شد ولی لینکی نگرفت. پول مشتری ${order.user_id} باید دستی برگردانده شود.`,
      )
      .catch(failed('out-of-stock', order));
  }
}

export async function tellRejected(db, api, orderId) {
  const order = getOrder(db, orderId);
  const reason = order.reject_reason ? `\nدلیل: ${order.reject_reason}` : '';
  await api
    .sendMessage(
      order.user_id,
      `رسید سفارش ${order.tracking_number} تایید نشد.${reason}\n\nمی‌توانید دوباره سفارش دهید یا به پشتیبانی پیام دهید.`,
    )
    .catch(failed('rejected', order));
}
