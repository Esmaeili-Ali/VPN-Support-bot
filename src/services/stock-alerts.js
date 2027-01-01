import { InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { listEmptyPlans, listLowPlans } from '../repositories/reports.js';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { listOwners } from '../repositories/users.js';
import { iranTime } from '../utils/time.js';

const MINUTE = 60_000;
const MAX_PLANS = 50; // keeps the message under Telegram's limit

// mute is the users column that holds the Iran date on which this warning is off.
export const ALERTS = {
  low: {
    label: 'کم شدن موجودی',
    title: '🟡 بیشتر از 80% لینک‌های این پلن‌ها فروخته شده است:',
    every: 60 * MINUTE,
    mute: 'low_stock_muted_on',
    list: listLowPlans,
    line: (plan) => `• ${plan.service_name}، ${plan.name}: ${plan.stock} لینک مانده`,
  },
  empty: {
    label: 'تمام شدن موجودی',
    title: '🔴 لینک‌های این پلن‌ها تمام شده است:',
    every: 30 * MINUTE,
    mute: 'empty_stock_muted_on',
    list: listEmptyPlans,
    line: (plan) => `• ${plan.service_name}، ${plan.name}`,
  },
};

export async function warnStock(db, api) {
  const today = iranTime(new Date()).date;
  for (const [type, alert] of Object.entries(ALERTS)) {
    const key = `${type}_stock_warned_at`;
    const plans = alert.list(db);
    if (!plans.length || Date.now() - (getSetting(db, key) ?? 0) < alert.every) continue;
    saveSetting(db, key, Date.now());

    const text = [alert.title, '', ...plans.slice(0, MAX_PLANS).map(alert.line)].join('\n');
    const keyboard = new InlineKeyboard()
      .text('افزودن لینک', 'admin:services')
      .row()
      .text('امروز این هشدار را نفرست', `alerts:mute:${type}`);
    for (const owner of listOwners(db)) {
      if (owner[alert.mute] === today) continue;
      await api
        .sendMessage(owner.telegram_id, text, { reply_markup: keyboard })
        .catch((error) => logError(error, { job: 'stock-alert', type }));
    }
  }
}
