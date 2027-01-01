import { Composer, InlineKeyboard, Keyboard } from 'grammy';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { setPendingStep } from '../repositories/users.js';

const DEFAULT_WELCOME = {
  text: 'سلام! به لوتوس وی‌پی‌ان خوش آمدید 🌸\nبرای شروع، یکی از گزینه‌های زیر را انتخاب کنید.',
};

const customerRows = [
  [{ id: 'buy', label: 'خرید سرویس', style: 'primary' }],
  [{ id: 'tutorial', label: 'آموزش اتصال' }, { id: 'support', label: 'پشتیبانی' }],
  [{ id: 'account', label: 'حساب کاربری' }, { id: 'invite', label: 'دعوت از دوستان' }],
];
const editWelcome = { id: 'edit_welcome', label: 'تغییر متن خوش آمدگویی' };

const isOwner = (ctx) => ctx.user.role === 'owner';
const rowsFor = (ctx) => (isOwner(ctx) ? [...customerRows, [editWelcome]] : customerRows);

// The same button exists in both menus, so both run the same handler.
function onButton(composer, { id, label }, handler) {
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

  for (const button of customerRows.flat()) {
    onButton(menu, button, async (ctx) => {
      const text = 'این بخش به‌زودی فعال می‌شود.';
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text, show_alert: true });
      else await ctx.reply(text);
    });
  }

  const owner = menu.filter(isOwner);

  onButton(owner, editWelcome, async (ctx) => {
    setPendingStep(db, ctx.from.id, editWelcome.id);
    if (ctx.callbackQuery) await ctx.answerCallbackQuery();
    await ctx.reply('متن جدید خوش‌آمدگویی را بفرستید.\nبرای انصراف، دستور /cancel را بفرستید.');
  });

  owner.on('message').filter((ctx) => ctx.user.pending_step === editWelcome.id, async (ctx) => {
    const { text, entities } = ctx.message;
    if (!text || text.startsWith('/')) {
      setPendingStep(db, ctx.from.id, editWelcome.id);
      await ctx.reply('فقط متن قابل قبول است. متن جدید را بفرستید یا /cancel را بزنید.');
      return;
    }
    saveSetting(db, 'welcome', { text, entities });
    await ctx.reply('متن خوش‌آمدگویی تغییر کرد. از این به بعد کاربران این پیام را می‌بینند:');
    await sendMenu(ctx);
  });

  return menu;
}
