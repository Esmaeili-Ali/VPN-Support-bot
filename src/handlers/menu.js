import { Composer, InlineKeyboard, Keyboard } from 'grammy';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { setPendingStep } from '../repositories/users.js';
import { alert, send } from '../utils/telegram.js';

const DEFAULT_WELCOME = {
  text: 'سلام! به لوتوس وی‌پی‌ان خوش آمدید 🌸\nبرای شروع، یکی از گزینه‌های زیر را انتخاب کنید.',
};

export const buttons = {
  buy: { id: 'buy', label: 'خرید سرویس', style: 'primary' },
  tutorial: { id: 'tutorial', label: 'آموزش اتصال' },
  support: { id: 'support', label: 'پشتیبانی' },
  account: { id: 'account', label: 'حساب کاربری' },
  invite: { id: 'invite', label: 'دعوت از دوستان' },
  panel: { id: 'panel', label: 'پنل مدیریت' },
};
const customerRows = [[buttons.buy], [buttons.tutorial, buttons.support], [buttons.account, buttons.invite]];
const EDIT_WELCOME = 'edit_welcome';

const rowsFor = (ctx) => (ctx.user.role === 'customer' ? customerRows : [...customerRows, [buttons.panel]]);

// The same button exists in both menus, so both run the same handler.
export function onButton(composer, { id, label }, handler) {
  composer.hears(label, handler);
  composer.callbackQuery(`menu:${id}`, handler);
}

export function createMenu(db) {
  const menu = new Composer();

  async function sendMenu(ctx) {
    const rows = rowsFor(ctx);
    const bottomMenu = rows.map((row) => row.map(({ label }) => Keyboard.text(label)));
    const glassMenu = rows.map((row) =>
      row.map(({ id, label, style }) => InlineKeyboard.text({ text: label, style }, `menu:${id}`)),
    );
    const { text, entities } = getSetting(db, 'welcome') ?? DEFAULT_WELCOME;

    // Telegram allows one keyboard per message, so two menus need two messages.
    await ctx.reply('منوی پایین صفحه فعال شد.', { reply_markup: Keyboard.from(bottomMenu).resized().persistent() });
    await ctx.reply(text, { entities, reply_markup: InlineKeyboard.from(glassMenu) });
  }

  menu.command('start', sendMenu);
  menu.command('cancel', (ctx) => ctx.reply(ctx.user.pending_step ? 'لغو شد.' : 'کاری برای لغو کردن نیست.'));

  for (const button of [buttons.tutorial, buttons.support, buttons.account, buttons.invite]) {
    onButton(menu, button, async (ctx) => {
      const text = 'این بخش به‌زودی فعال می‌شود.';
      if (ctx.callbackQuery) await alert(ctx, text);
      else await ctx.reply(text);
    });
  }

  const owner = menu.filter((ctx) => ctx.user.role === 'owner');

  owner.callbackQuery('admin:welcome', async (ctx) => {
    setPendingStep(db, ctx.from.id, EDIT_WELCOME);
    await send(ctx, 'متن جدید خوش‌آمدگویی را بفرستید.\nبرای انصراف، دستور /cancel را بفرستید.');
  });

  owner.on('message').filter((ctx) => ctx.user.pending_step === EDIT_WELCOME, async (ctx) => {
    const { text, entities } = ctx.message;
    if (!text || text.startsWith('/')) {
      setPendingStep(db, ctx.from.id, EDIT_WELCOME);
      await ctx.reply('فقط متن قابل قبول است. متن جدید را بفرستید یا /cancel را بزنید.');
      return;
    }
    saveSetting(db, 'welcome', { text, entities });
    await ctx.reply('متن خوش‌آمدگویی تغییر کرد. از این به بعد کاربران این پیام را می‌بینند:');
    await sendMenu(ctx);
  });

  return menu;
}
