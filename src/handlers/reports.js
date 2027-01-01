import { Composer, InlineKeyboard } from 'grammy';
import { countNewUsers, getOpenWork, getSales, listEmptyPlans, listLowPlans } from '../repositories/reports.js';
import { setStockMuted } from '../repositories/users.js';
import { ALERTS } from '../services/stock-alerts.js';
import { formatPrice } from '../utils/money.js';
import { alert, edit } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';

const today = () => iranTime(new Date()).date;

// /stats has to run before the panel, which would take it for the answer to its question.
export function createReports(db) {
  const reports = new Composer();
  const staff = reports.filter((ctx) => ctx.user.role !== 'customer');
  const owner = staff.filter((ctx) => ctx.user.role === 'owner');

  staff.command('stats', async (ctx) => {
    const { persianDate, time } = iranTime(new Date());
    const period = [new Date(`${today()}T00:00:00+03:30`).toISOString(), new Date(Date.now() + 1).toISOString()];
    const sales = getSales(db, ...period);
    const open = getOpenWork(db);
    await ctx.reply(
      [
        `آمار امروز تا ساعت ${time} (${persianDate})`,
        '',
        `فروش تحویل‌شده: ${sales.count}`,
        ...(ctx.user.role === 'owner' ? [`درآمد: ${formatPrice(sales.revenue)}`] : []),
        `کاربران جدید: ${countNewUsers(db, ...period)}`,
        `کل کاربران: ${open.users}`,
        '',
        `سفارش منتظر پرداخت: ${open.unpaid}`,
        `رسید منتظر بررسی: ${open.receipts}`,
        `لینک تحویل‌نشده: ${open.undelivered}`,
        `گفتگوی باز پشتیبانی: ${open.tickets}`,
        '',
        `پلن‌های کم‌موجودی: ${listLowPlans(db).length}`,
        `پلن‌های تمام‌شده: ${listEmptyPlans(db).length}`,
      ].join('\n'),
    );
  });

  function alertsScreen(ctx) {
    const keyboard = new InlineKeyboard();
    for (const [type, { label, mute }] of Object.entries(ALERTS)) {
      const muted = ctx.user[mute] === today();
      keyboard.text(`${muted ? '🔕' : '🔔'} ${label}`, `alerts:${muted ? 'on' : 'off'}:${type}`).row();
    }
    return [
      'هشدارهای موجودی\n\nبا زدن هر کدام، آن هشدار فقط برای امروز و فقط برای شما خاموش یا روشن می‌شود.',
      keyboard.text('بازگشت', 'admin:panel'),
    ];
  }

  owner.callbackQuery('alerts:list', (ctx) => edit(ctx, ...alertsScreen(ctx)));
  owner.callbackQuery(/^alerts:(on|off):(low|empty)$/, async (ctx) => {
    const { mute } = ALERTS[ctx.match[2]];
    ctx.user[mute] = ctx.match[1] === 'off' ? today() : null;
    setStockMuted(db, ctx.from.id, mute, ctx.user[mute]);
    await edit(ctx, ...alertsScreen(ctx));
  });
  owner.callbackQuery(/^alerts:mute:(low|empty)$/, async (ctx) => {
    setStockMuted(db, ctx.from.id, ALERTS[ctx.match[1]].mute, today());
    await alert(ctx, 'این هشدار تا آخر امروز برای شما خاموش شد.');
  });

  return reports;
}
