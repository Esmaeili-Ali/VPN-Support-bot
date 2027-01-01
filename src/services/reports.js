import { GrammyError } from 'grammy';
import { logError } from '../bot/bot.js';
import {
  countNewReferrals,
  countNewUsers,
  countPromotions,
  getBestCustomer,
  getBestSalesman,
  getOpenWork,
  getSales,
  getSalesByPlan,
} from '../repositories/reports.js';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { listOwners } from '../repositories/users.js';
import { formatPrice } from '../utils/money.js';
import { userLabel } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FRIDAY = 5;
const MAX_MISSED = 7; // after a long time off, only this many old reports are sent
const MAX_PLANS = 30; // keeps the message under Telegram's limit

const addDays = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

// A report ends at 23:59 and begins where the previous one ended, so every sale is in exactly one report.
const endOfReport = (date) => new Date(`${date}T23:59:00+03:30`).toISOString();
const persianDate = (date) => iranTime(`${date}T12:00:00+03:30`).persianDate;

const planName = ({ service, plan }) => `${service}، ${plan}`;

export function dailyReport(db, date) {
  const period = [endOfReport(addDays(date, -1)), endOfReport(date)];
  const sales = getSales(db, ...period);
  const plans = getSalesByPlan(db, ...period);
  const open = getOpenWork(db);
  return [
    `📊 گزارش روزانه ${persianDate(date)}`,
    '',
    `درآمد: ${formatPrice(sales.revenue)}`,
    `فروش تحویل‌شده: ${sales.count}`,
    `جمع تخفیف‌ها: ${formatPrice(sales.discounts)}`,
    `پرفروش‌ترین پلن: ${plans.length ? planName(plans[0]) : 'ندارد'}`,
    ...(plans.length ? ['', 'فروش هر پلن:'] : []),
    ...plans.slice(0, MAX_PLANS).map((plan) => `• ${planName(plan)}: ${plan.count} عدد، ${formatPrice(plan.revenue)}`),
    '',
    `کاربران جدید: ${countNewUsers(db, ...period)}`,
    `دعوت‌های موفق جدید: ${countNewReferrals(db, ...period)}`,
    `ارتقاهای تاییدشده: ${countPromotions(db, ...period)}`,
    '',
    'همین الان:',
    `سفارش منتظر پرداخت: ${open.unpaid}`,
    `رسید منتظر بررسی: ${open.receipts}`,
    `گفتگوی باز پشتیبانی: ${open.tickets}`,
  ].join('\n');
}

// friday is the last day of the week. The week begins on Saturday.
export function weeklyReport(db, friday) {
  const period = [endOfReport(addDays(friday, -7)), endOfReport(friday)];
  const sales = getSales(db, ...period);
  const [topPlan] = getSalesByPlan(db, ...period);
  const customer = getBestCustomer(db, ...period);
  const salesman = getBestSalesman(db, ...period);
  const person = (user) => (user ? `${userLabel(user)}، آیدی ${user.telegram_id}، ${formatPrice(user.revenue)}` : 'ندارد');
  return [
    `📈 گزارش هفتگی ${persianDate(addDays(friday, -6))} تا ${persianDate(friday)}`,
    '',
    `درآمد: ${formatPrice(sales.revenue)}`,
    `فروش تحویل‌شده: ${sales.count}`,
    `جمع تخفیف‌ها: ${formatPrice(sales.discounts)}`,
    `پرفروش‌ترین پلن: ${topPlan ? `${planName(topPlan)} (${topPlan.count} عدد)` : 'ندارد'}`,
    '',
    `بهترین مشتری: ${person(customer)}`,
    `بهترین فروشنده (خرید دعوت‌شده‌ها): ${person(salesman)}`,
  ].join('\n');
}

// Network errors and a busy Telegram (429, 5xx) are thrown, so the report stays unsent and the next run tries again.
async function sendToOwners(db, api, text) {
  for (const { telegram_id: ownerId } of listOwners(db)) {
    try {
      await api.sendMessage(ownerId, text);
    } catch (error) {
      if (!(error instanceof GrammyError) || error.error_code >= 429) throw error;
      logError(error, { job: 'report' });
    }
  }
}

// Sends every report from the last sent one up to lastDue. The very first run only remembers where to start.
async function sendDue(db, api, key, lastDue, step, build) {
  const last = getSetting(db, key);
  if (!last) return saveSetting(db, key, lastDue);
  const oldest = addDays(lastDue, -step * (MAX_MISSED - 1));
  for (let date = [addDays(last, step), oldest].sort().at(-1); date <= lastDue; date = addDays(date, step)) {
    await sendToOwners(db, api, build(db, date));
    saveSetting(db, key, date);
  }
}

let running = false;

export async function sendReports(db, api) {
  if (running) return;
  running = true;
  try {
    // One minute ahead, the date changes at exactly 23:59.
    const lastDay = addDays(iranTime(new Date(Date.now() + MINUTE)).date, -1);
    await sendDue(db, api, 'daily_report_for', lastDay, 1, dailyReport);
    const sinceFriday = (new Date(lastDay).getUTCDay() - FRIDAY + 7) % 7;
    await sendDue(db, api, 'weekly_report_for', addDays(lastDay, -sinceFriday), 7, weeklyReport);
  } finally {
    running = false;
  }
}
