import { logError } from '../bot/bot.js';
import { expireDueOrders } from '../repositories/orders.js';

// shortcut: if sending fails, the customer is not told again, add retries if that turns out to matter.
// The order itself is already expired in the database.
export async function expireOrders(db, api) {
  for (const order of expireDueOrders(db)) {
    const text =
      `سفارش ${order.tracking_number} منقضی شد، چون رسیدی برای آن نرسید.\n` +
      'اگر هنوز پرداخت نکرده‌اید، برای خرید دوباره پلن را انتخاب کنید.\n' +
      'اگر پرداخت کرده‌اید، به پشتیبانی پیام دهید.';
    await api
      .sendMessage(order.user_id, text)
      .catch((error) => logError(error, { job: 'expire-orders', order: order.tracking_number }));
  }
}
