import { Composer, InlineKeyboard } from 'grammy';
import { getLastPurchase } from '../repositories/orders.js';
import { countQualifiedReferrals } from '../repositories/users.js';
import { discountFor } from '../services/discounts.js';
import { formatPrice } from '../utils/money.js';
import { answer, codeEntity } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';
import { buttons, onButton } from './menu.js';

const referralLink = (ctx) => `https://t.me/${ctx.me.username}?start=${ctx.user.referral_code}`;

export function createAccount(db, salesmanLevels) {
  const account = new Composer();

  onButton(account, buttons.account, async (ctx) => {
    const link = referralLink(ctx);
    const codes = [link];
    const { salesman_level: level } = ctx.user;
    const discount = discountFor(ctx.user, { salesman_discount: 1 }, salesmanLevels).percent;
    let text =
      `حساب کاربری شما\n\nآیدی تلگرام: ${ctx.from.id}\n` +
      (level ? `سطح فروشنده: ${level}\n` : '') +
      (discount ? `تخفیف شما: ${discount}%\n` : '') +
      `دعوت‌های موفق: ${countQualifiedReferrals(db, ctx.from.id)}\n\nلینک دعوت:\n${link}\n\n`;

    const purchase = getLastPurchase(db, ctx.from.id);
    if (purchase) {
      const { persianDate, time } = iranTime(purchase.delivered_at);
      text +=
        `آخرین خرید:\nسرویس: ${purchase.service}\nپلن: ${purchase.plan}\nمبلغ: ${formatPrice(purchase.price)}\n` +
        `تاریخ: ${persianDate} ساعت ${time}\nشماره پیگیری: ${purchase.tracking_number}\n\nلینک اشتراک:\n${purchase.url}`;
      codes.push(purchase.url);
    } else {
      text += 'هنوز خریدی ندارید.';
    }

    if (ctx.callbackQuery) await answer(ctx);
    await ctx.reply(text, { entities: codes.map((code) => codeEntity(text, code)) });
  });

  onButton(account, buttons.invite, async (ctx) => {
    const link = referralLink(ctx);
    const text =
      `لینک دعوت شما:\n${link}\n\n` +
      'هر کسی که با این لینک برای اولین بار وارد ربات شود، دعوت شما به حساب می‌آید. ' +
      'بعد از اولین خرید او، دعوت موفق حساب می‌شود.\n\n' +
      `دعوت‌های موفق شما: ${countQualifiedReferrals(db, ctx.from.id)}`;
    if (ctx.callbackQuery) await answer(ctx);
    await ctx.reply(text, {
      entities: [codeEntity(text, link)],
      reply_markup: new InlineKeyboard().url('ارسال برای دوستان', `https://t.me/share/url?url=${encodeURIComponent(link)}`),
    });
  });

  return account;
}
