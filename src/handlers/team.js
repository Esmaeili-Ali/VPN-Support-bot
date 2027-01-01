import { Composer, InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { audit } from '../repositories/audit.js';
import {
  countQualifiedReferrals,
  decidePromotion,
  findUser,
  listAdmins,
  listPendingPromotions,
  listSalesmen,
  setPendingStep,
  setRole,
  setSalesmanLevel,
} from '../repositories/users.js';
import { reachedLevel, sendPromotion } from '../services/promotions.js';
import { toLatinDigits } from '../utils/money.js';
import { alert, answer, edit, RLM, send, userLabel } from '../utils/telegram.js';

const ASK_ID = 'آیدی عددی تلگرام کاربر را بفرستید. کاربر باید قبلا ربات را استارت کرده باشد.';
const NOT_FOUND = 'کاربری با این آیدی پیدا نشد. باید یک بار ربات را استارت کرده باشد. آیدی را دوباره بفرستید.';

export function createTeam(db, levels) {
  const team = new Composer();
  const owner = team.filter((ctx) => ctx.user.role === 'owner');

  function adminsScreen(notice = '') {
    const admins = listAdmins(db);
    const keyboard = new InlineKeyboard();
    for (const admin of admins) keyboard.text(RLM + userLabel(admin), `team:admin:${admin.telegram_id}`).row();
    keyboard.text('افزودن مدیر', 'team:add_admin').row().text('بازگشت', 'admin:panel');
    return [`${notice}${admins.length ? 'مدیران:' : 'هنوز مدیری ندارید.'}`, keyboard];
  }

  function salesmenScreen() {
    const salesmen = listSalesmen(db);
    const keyboard = new InlineKeyboard();
    for (const user of salesmen) {
      keyboard.text(`${RLM}${userLabel(user)} | سطح ${user.salesman_level}`, `team:salesman:${user.telegram_id}`).row();
    }
    keyboard.text('تغییر سطح با آیدی', 'team:find_salesman').row().text('بازگشت', 'admin:panel');
    return [salesmen.length ? 'فروشندگان:' : 'هنوز فروشنده‌ای ندارید.', keyboard];
  }

  function salesmanScreen(user, notice = '') {
    const keyboard = new InlineKeyboard();
    levels.forEach(({ discount }, index) => {
      keyboard.text(`سطح ${index + 1} (${discount}%)`, `team:level:${user.telegram_id}:${index + 1}`);
    });
    keyboard.row().text('بدون سطح', `team:level:${user.telegram_id}:0`).danger();
    keyboard.row().text('بازگشت', 'team:salesmen');
    return [
      `${notice}کاربر: ${userLabel(user)}\nآیدی: ${user.telegram_id}\nسطح فعلی: ${user.salesman_level || 'ندارد'}\n` +
        `دعوت‌های موفق: ${countQualifiedReferrals(db, user.telegram_id)}\n\nسطح جدید را انتخاب کنید:`,
      keyboard,
    ];
  }

  async function ask(ctx, step, back) {
    setPendingStep(db, ctx.from.id, step);
    await edit(ctx, ASK_ID, new InlineKeyboard().text('انصراف', back));
  }

  owner.callbackQuery('team:admins', (ctx) => edit(ctx, ...adminsScreen()));
  owner.callbackQuery('team:add_admin', (ctx) => ask(ctx, 'add_admin', 'team:admins'));
  owner.callbackQuery(/^team:admin:(\d+)$/, async (ctx) => {
    const user = findUser(db, Number(ctx.match[1]));
    if (user?.role !== 'admin') return edit(ctx, ...adminsScreen());
    const keyboard = new InlineKeyboard()
      .text('حذف از مدیران', `team:remove_admin:${user.telegram_id}`)
      .danger()
      .text('بازگشت', 'team:admins');
    await edit(ctx, `مدیر: ${userLabel(user)}\nآیدی: ${user.telegram_id}`, keyboard);
  });
  owner.callbackQuery(/^team:remove_admin:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    if (!setRole(db, id, 'admin', 'customer')) return edit(ctx, ...adminsScreen());
    audit(db, ctx.from.id, 'role', `user:${id}`, 'admin', 'customer');
    await edit(ctx, ...adminsScreen('مدیر حذف شد.\n\n'));
  });

  owner.callbackQuery('team:salesmen', (ctx) => edit(ctx, ...salesmenScreen()));
  owner.callbackQuery('team:find_salesman', (ctx) => ask(ctx, 'find_salesman', 'team:salesmen'));
  owner.callbackQuery(/^team:salesman:(\d+)$/, async (ctx) => {
    const user = findUser(db, Number(ctx.match[1]));
    await edit(ctx, ...(user ? salesmanScreen(user) : salesmenScreen()));
  });
  owner.callbackQuery(/^team:level:(\d+):([0-3])$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const level = Number(ctx.match[2]);
    const user = findUser(db, id);
    if (!user) return edit(ctx, ...salesmenScreen());
    if (user.salesman_level !== level) {
      setSalesmanLevel(db, id, level, reachedLevel(levels, countQualifiedReferrals(db, id)));
      audit(db, ctx.from.id, 'salesman_level', `user:${id}`, String(user.salesman_level), String(level));
    }
    await edit(ctx, ...salesmanScreen(findUser(db, id), 'ذخیره شد.\n\n'));
  });

  owner.callbackQuery('team:promotions', async (ctx) => {
    const pending = listPendingPromotions(db);
    if (!pending.length) return alert(ctx, 'ارتقایی در انتظار تایید نیست.');
    await answer(ctx);
    for (const { telegram_id: id } of pending) await sendPromotion(db, ctx.api, ctx.chat.id, id);
  });

  owner.callbackQuery(/^team:(promote|decline):(\d+):([1-3])$/, async (ctx) => {
    const approved = ctx.match[1] === 'promote';
    const id = Number(ctx.match[2]);
    const level = Number(ctx.match[3]);
    const before = findUser(db, id);
    if (!decidePromotion(db, id, level, approved)) return alert(ctx, 'این درخواست قبلا بررسی شده است.');

    audit(
      db,
      ctx.from.id,
      approved ? 'promotion_approved' : 'promotion_declined',
      `user:${id}`,
      String(before.salesman_level),
      String(level),
    );
    await edit(ctx, `ارتقای ${userLabel(before)} به سطح ${level} ${approved ? 'تایید شد ✅' : 'رد شد ❌'}`);
    if (!approved) return;
    await ctx.api
      .sendMessage(id, `تبریک! از این به بعد روی خریدهای خود ${levels[level - 1].discount}% تخفیف دارید.`)
      .catch((error) => logError(error, { job: 'promotion-notice', user: id }));
  });

  owner.on('message').filter((ctx) => ['add_admin', 'find_salesman'].includes(ctx.user.pending_step), async (ctx) => {
    const step = ctx.user.pending_step;
    const idText = toLatinDigits(ctx.message.text ?? '').trim();
    const user = /^\d{1,15}$/.test(idText) ? findUser(db, Number(idText)) : undefined;
    if (!user) {
      setPendingStep(db, ctx.from.id, step);
      const back = step === 'add_admin' ? 'team:admins' : 'team:salesmen';
      return send(ctx, NOT_FOUND, new InlineKeyboard().text('انصراف', back));
    }
    if (step === 'find_salesman') return send(ctx, ...salesmanScreen(user));

    if (user.banned) return send(ctx, ...adminsScreen('این کاربر مسدود است و نمی‌تواند مدیر شود.\n\n'));
    if (!setRole(db, user.telegram_id, 'customer', 'admin')) {
      return send(ctx, ...adminsScreen('این کاربر از قبل مدیر یا مالک است.\n\n'));
    }
    audit(db, ctx.from.id, 'role', `user:${user.telegram_id}`, 'customer', 'admin');
    await send(ctx, ...adminsScreen(`${userLabel(user)} مدیر شد. برای دیدن پنل باید دستور /start را بفرستد.\n\n`));
  });

  return team;
}
