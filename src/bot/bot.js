import { Bot, GrammyError, HttpError, InlineKeyboard } from 'grammy';
import { createAccount } from '../handlers/account.js';
import { createApps } from '../handlers/apps.js';
import { createBroadcasts } from '../handlers/broadcasts.js';
import { createCustomers } from '../handlers/customers.js';
import { createMenu } from '../handlers/menu.js';
import { createOffers } from '../handlers/offers.js';
import { createPanel } from '../handlers/panel.js';
import { createReceipts } from '../handlers/receipts.js';
import { createReports } from '../handlers/reports.js';
import { createShop } from '../handlers/shop.js';
import { createSupportChat, createSupportDesk } from '../handlers/support.js';
import { createTeam } from '../handlers/team.js';
import { createTutorials } from '../handlers/tutorials.js';
import { createWave } from '../handlers/wave.js';
import { listStaff, registerUser, setPendingStep } from '../repositories/users.js';
import { alert, userLabel } from '../utils/telegram.js';
import { createFloodGuard, MAX_WARNINGS } from './flood.js';

// Never log these error objects whole: HttpError wraps a request URL that contains
// the bot token, and GrammyError carries the message payload.
export function describeError(error) {
  if (error instanceof GrammyError) {
    return { type: 'telegram', method: error.method, code: error.error_code, message: error.description };
  }
  if (error instanceof HttpError) {
    return { type: 'network', message: error.message };
  }
  return { type: 'internal', message: error?.stack ?? String(error) };
}

export function logError(error, details = {}) {
  console.error(JSON.stringify({ level: 'error', ...details, ...describeError(error) }));
}

const say = (ctx, text) => (ctx.callbackQuery ? alert(ctx, text) : ctx.reply(text));

async function tellStaffAboutBan(ctx, db) {
  const keyboard = new InlineKeyboard().text('دیدن مشتری', `customer:view:${ctx.from.id}`);
  for (const { telegram_id: staffId } of listStaff(db)) {
    await ctx.api
      .sendMessage(staffId, `🚫 ${userLabel(ctx.user)} (آیدی ${ctx.from.id}) بعد از ${MAX_WARNINGS} اخطار اسپم خودکار مسدود شد.`, {
        reply_markup: keyboard,
      })
      .catch((error) => logError(error, { job: 'auto-ban' }));
  }
}

export function createBot(token, db, salesmanLevels) {
  const bot = new Bot(token);
  bot.catch(({ error, ctx }) => logError(error, { updateId: ctx.update.update_id }));

  const checkFlood = createFloodGuard(db, bot.api);

  bot.chatType('private').on(['message', 'callback_query:data'], async (ctx, next) => {
    const inviterCode = ctx.message?.text?.match(/^\/start (\S+)$/)?.[1];
    ctx.user = registerUser(db, ctx.from, inviterCode);
    switch (checkFlood(ctx)) {
      case 'ignore':
        return;
      case 'warn':
        await say(
          ctx,
          `⚠️ پیام‌های شما خیلی زیاد است. تا 1 دقیقه به شما پاسخ نمی‌دهیم.\n` +
            `اخطار ${ctx.user.flood_warnings} از ${MAX_WARNINGS}. با اخطار ${MAX_WARNINGS} مسدود می‌شوید.`,
        );
        return;
      case 'ban':
        await say(ctx, 'شما به خاطر ارسال پیام‌های زیاد مسدود شدید! با ادمین‌ها تماس بگیرید.');
        await tellStaffAboutBan(ctx, db);
        return;
    }
    if (ctx.user.banned) {
      await say(ctx, 'شما مسدود شده‌اید! با ادمین‌ها تماس بگیرید.');
      return;
    }
    // A pending step only covers the very next action. Handlers still see it in ctx.user.
    if (ctx.user.pending_step) setPendingStep(db, ctx.from.id, null);
    await next();
  }, createMenu(db), createSupportDesk(db), createAccount(db, salesmanLevels), createShop(db, salesmanLevels),
  createTutorials(db), createCustomers(db), createReports(db), createPanel(db), createTeam(db, salesmanLevels), createApps(db), createBroadcasts(db), createOffers(db),
  createSupportChat(db), createReceipts(db), createWave());

  return bot;
}
