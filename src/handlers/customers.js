import { Composer, InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { MAX_WARNINGS } from '../bot/flood.js';
import { audit } from '../repositories/audit.js';
import { getPlan, listPlans, listServices } from '../repositories/catalog.js';
import {
  findCustomers,
  getCustomerStats,
  getSoldUrl,
  giveUrl,
  listOrders,
  listSoldUrls,
  listUserTickets,
  PAGE_SIZE,
  setBanned,
  setPersonalDiscount,
} from '../repositories/customers.js';
import { countQualifiedReferrals, findUser, setPendingStep } from '../repositories/users.js';
import { formatPrice, toLatinDigits } from '../utils/money.js';
import { alert, codeEntity, edit, RLM, send, userLabel } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';
import { buttons } from './menu.js';

const ASK_CUSTOMER = 'آیدی عددی یا یوزرنیم مشتری را بفرستید.';
const NOT_FOUND = 'مشتری پیدا نشد. باید یک بار ربات را استارت کرده باشد.';
const ROLES = { owner: 'مالک', admin: 'مدیر', customer: 'مشتری' };
const ORDER_STATUSES = {
  AWAITING_RECEIPT: 'منتظر پرداخت',
  REPLACED: 'جایگزین شده',
  EXPIRED: 'منقضی شده',
  RECEIPT_SUBMITTED: 'منتظر بررسی رسید',
  REJECTED: 'رد شده',
  APPROVED_PENDING_DELIVERY: 'تایید شده، لینک هنوز نرسیده',
  APPROVED_OUT_OF_STOCK: 'تایید شده، لینک تمام شده بود',
  COMPLETED: 'تحویل شده',
};

const dateTime = (date) => {
  const { persianDate, time } = iranTime(date);
  return `${persianDate} ساعت ${time}`;
};

// Commands here have to run before the panel, which would take them for the answer to its question.
export function createCustomers(db) {
  const customers = new Composer();
  const staff = customers.filter((ctx) => ctx.user.role !== 'customer');
  const owner = staff.filter((ctx) => ctx.user.role === 'owner');

  function customerScreen(ctx, id, notice = '') {
    const user = findUser(db, id);
    const stats = getCustomerStats(db, id);
    const inviter = user.referred_by && findUser(db, user.referred_by);
    const lines = [
      `${notice}نام: ${userLabel(user)}`,
      `آیدی: ${id}`,
      `نقش: ${ROLES[user.role]}${user.banned ? ' (مسدود)' : ''}`,
      `عضویت: ${dateTime(user.joined_at)}`,
      `اخطار اسپم: ${user.flood_warnings} از ${MAX_WARNINGS}`,
      '',
      `خریدها: ${stats.purchases}`,
      `جمع پرداخت: ${formatPrice(stats.paid)}`,
      `سطح فروشنده: ${user.salesman_level || 'ندارد'}`,
      `تخفیف شخصی: ${user.personal_discount ? `${user.personal_discount}%` : 'ندارد'}`,
      `دعوت‌های موفق: ${countQualifiedReferrals(db, id)}`,
      `دعوت‌کننده: ${inviter ? `${userLabel(inviter)} - ${inviter.telegram_id}` : 'ندارد'}`,
    ];
    const keyboard = new InlineKeyboard()
      .text(`لینک‌ها (${stats.urls})`, `customer:urls:${id}:0`)
      .text(`سفارش‌ها (${stats.orders})`, `customer:orders:${id}:0`)
      .row()
      .text(`گفتگوهای پشتیبانی (${stats.tickets})`, `customer:tickets:${id}:0`)
      .row()
      .text('دادن لینک', `customer:plans:${id}`);
    if (ctx.user.role === 'owner') keyboard.text('تخفیف شخصی', `customer:discount:${id}`);
    if (user.role === 'customer') {
      keyboard.row().text(user.banned ? 'رفع مسدودی' : 'مسدود کردن', `customer:ban:${id}:${user.banned ? 0 : 1}`);
      if (!user.banned) keyboard.danger();
    }
    return [lines.join('\n'), keyboard.row().text('بازگشت', 'admin:panel')];
  }

  // Finishes a list page with previous, next and back buttons.
  function addPaging(keyboard, list, id, page, count) {
    keyboard.row();
    if (page > 0) keyboard.text('قبلی', `customer:${list}:${id}:${page - 1}`);
    if (count > (page + 1) * PAGE_SIZE) keyboard.text('بعدی', `customer:${list}:${id}:${page + 1}`);
    return keyboard.row().text('بازگشت', `customer:view:${id}`);
  }

  // Handles customer:<action>:<id>[:<value>] after checking that the user exists.
  function on(composer, action, handler) {
    composer.callbackQuery(new RegExp(`^customer:${action}:(\\d+)(?::(\\d+))?$`), async (ctx) => {
      const user = findUser(db, Number(ctx.match[1]));
      if (!user) return alert(ctx, NOT_FOUND);
      await handler(ctx, user, Number(ctx.match[2] ?? 0));
    });
  }

  staff.callbackQuery('customer:find', async (ctx) => {
    setPendingStep(db, ctx.from.id, 'find_customer');
    await edit(ctx, ASK_CUSTOMER, new InlineKeyboard().text('انصراف', 'admin:panel'));
  });

  on(staff, 'view', (ctx, { telegram_id: id }) => edit(ctx, ...customerScreen(ctx, id)));

  on(staff, 'urls', async (ctx, { telegram_id: id }, page) => {
    let text = 'لینک‌ها:';
    const entities = [];
    for (const sold of listSoldUrls(db, id, page)) {
      const price = sold.price ? formatPrice(sold.price) : 'رایگان';
      text += `\n\n${sold.service} | ${sold.plan} | ${price}\n${dateTime(sold.bought_at)}\n`;
      entities.push({ type: 'code', offset: text.length, length: sold.url.length });
      text += sold.url;
    }
    const { urls } = getCustomerStats(db, id);
    await edit(ctx, urls ? text : 'این مشتری هنوز لینکی نگرفته است.', addPaging(new InlineKeyboard(), 'urls', id, page, urls), entities);
  });

  on(staff, 'orders', async (ctx, { telegram_id: id }, page) => {
    const items = listOrders(db, id, page).map(
      (order) =>
        `شماره ${order.tracking_number}\n${order.service} | ${order.plan} | ${formatPrice(order.price)}\n` +
        `${dateTime(order.created_at)}\nوضعیت: ${ORDER_STATUSES[order.status]}` +
        (order.reject_reason ? `\nدلیل رد: ${order.reject_reason}` : ''),
    );
    const { orders } = getCustomerStats(db, id);
    await edit(
      ctx,
      items.length ? ['سفارش‌ها:', ...items].join('\n\n') : 'این مشتری هنوز سفارشی ندارد.',
      addPaging(new InlineKeyboard(), 'orders', id, page, orders),
    );
  });

  on(staff, 'tickets', async (ctx, { telegram_id: id }, page) => {
    const keyboard = new InlineKeyboard();
    for (const ticket of listUserTickets(db, id, page)) {
      const status = ticket.status === 'OPEN' ? 'باز' : 'بسته';
      keyboard.text(`گفتگوی ${ticket.id} | ${iranTime(ticket.created_at).persianDate} | ${status}`, `support:view:${ticket.id}`).row();
    }
    const { tickets } = getCustomerStats(db, id);
    await edit(
      ctx,
      tickets ? 'گفتگوهای پشتیبانی:' : 'این مشتری هنوز با پشتیبانی گفتگو نکرده است.',
      addPaging(keyboard, 'tickets', id, page, tickets),
    );
  });

  // Returns a Persian sentence that says what happened.
  function changeBan(ctx, user, banned) {
    if (user.role !== 'customer') return 'مالک و مدیر را نمی‌توان مسدود کرد.';
    if (!setBanned(db, user.telegram_id, banned)) return banned ? 'این کاربر از قبل مسدود است.' : 'این کاربر مسدود نیست.';
    audit(db, ctx.from.id, 'banned', `user:${user.telegram_id}`, banned ? '0' : '1', banned ? '1' : '0');
    return banned ? 'کاربر مسدود شد.' : 'مسدودی کاربر برداشته شد.';
  }

  on(staff, 'ban', (ctx, user, banned) => {
    const result = changeBan(ctx, user, banned === 1);
    return edit(ctx, ...customerScreen(ctx, user.telegram_id, `${result}\n\n`));
  });

  on(owner, 'discount', async (ctx, user) => {
    setPendingStep(db, ctx.from.id, `customer_discount:${user.telegram_id}`);
    await edit(
      ctx,
      `درصد تخفیف شخصی ${userLabel(user)} را بفرستید، از 1 تا 99. برای حذف تخفیف، 0 بفرستید.`,
      new InlineKeyboard().text('انصراف', `customer:view:${user.telegram_id}`),
    );
  });

  on(staff, 'plans', async (ctx, { telegram_id: id }) => {
    const plans = listServices(db).flatMap((service) => listPlans(db, service.id)).filter((plan) => plan.stock);
    const keyboard = new InlineKeyboard();
    for (const plan of plans) {
      keyboard.text(`${RLM}${plan.service_name} | ${plan.name} | ${plan.stock} لینک`, `customer:confirm:${id}:${plan.id}`).row();
    }
    await edit(
      ctx,
      plans.length ? 'لینک کدام پلن داده شود؟' : 'هیچ پلنی لینک فروخته‌نشده ندارد.',
      keyboard.text('بازگشت', `customer:view:${id}`),
    );
  });

  on(staff, 'confirm', async (ctx, user, planId) => {
    const plan = getPlan(db, planId);
    if (!plan?.stock) return alert(ctx, 'این پلن لینکی ندارد.');
    const { urls } = getCustomerStats(db, user.telegram_id);
    await edit(
      ctx,
      `یک لینک رایگان از «${plan.service_name}، ${plan.name}» به ${userLabel(user)} داده شود؟\n\n` +
        'این لینک از موجودی کم می‌شود و جزو درآمد و دعوت‌های موفق حساب نمی‌شود.',
      new InlineKeyboard()
        .text('بله، بفرست', `customer:give:${user.telegram_id}:${plan.id}-${urls}`)
        .success()
        .text('انصراف', `customer:view:${user.telegram_id}`),
    );
  });

  // If sending fails, staff get a button to send the same URL again.
  async function deliver(ctx, sold) {
    const text =
      `یک لینک اشتراک از طرف پشتیبانی برای شما ثبت شد 🎁\n\nسرویس: ${sold.service}\nپلن: ${sold.plan}\n\n` +
      `لینک اشتراک شما (برای کپی، روی آن بزنید):\n${sold.url}`;
    try {
      await ctx.api.sendMessage(sold.user_id, text, { entities: [codeEntity(text, sold.url)] });
    } catch (error) {
      logError(error, { job: 'give-url', sold: sold.id });
      const keyboard = new InlineKeyboard()
        .text('ارسال دوباره', `customer:resend:${sold.user_id}:${sold.id}`)
        .row()
        .text('بازگشت', `customer:view:${sold.user_id}`);
      return edit(ctx, '⚠️ لینک برای مشتری ثبت شد، اما به او نرسید. شاید ربات را بسته باشد.', keyboard);
    }
    await edit(ctx, ...customerScreen(ctx, sold.user_id, 'لینک به مشتری رسید ✅\n\n'));
  }

  staff.callbackQuery(/^customer:give:(\d+):(\d+)-(\d+)$/, async (ctx) => {
    const [id, planId, urlsBefore] = ctx.match.slice(1).map(Number);
    const sold = findUser(db, id) && giveUrl(db, id, planId, urlsBefore);
    if (!sold) return alert(ctx, 'انجام نشد. یا این لینک قبلا داده شده، یا موجودی این پلن تمام شده است.');
    audit(db, ctx.from.id, 'url_given', `user:${id}`, null, `sold_url:${sold.id}`);
    await deliver(ctx, sold);
  });

  on(staff, 'resend', async (ctx, user, soldId) => {
    const sold = getSoldUrl(db, soldId);
    if (sold?.user_id !== user.telegram_id) return alert(ctx, NOT_FOUND);
    await deliver(ctx, sold);
  });

  async function showMatches(ctx, matches) {
    if (matches.length === 1) return send(ctx, ...customerScreen(ctx, matches[0].telegram_id));
    const keyboard = new InlineKeyboard();
    for (const user of matches) keyboard.text(`${RLM}${userLabel(user)} | ${user.telegram_id}`, `customer:view:${user.telegram_id}`).row();
    await send(ctx, 'چند نفر پیدا شد. یکی را انتخاب کنید:', keyboard);
  }

  const find = (text) => findCustomers(db, toLatinDigits(text).trim());

  staff.command('user', async (ctx) => {
    const matches = ctx.match ? find(ctx.match) : [];
    if (!matches.length) return ctx.reply(ctx.match ? NOT_FOUND : 'آیدی را بعد از دستور بنویسید. مثال:\n/user 123456');
    await showMatches(ctx, matches);
  });

  for (const command of ['ban', 'unban']) {
    staff.command(command, async (ctx) => {
      const id = toLatinDigits(ctx.match).trim();
      if (!/^\d{1,15}$/.test(id)) return ctx.reply(`آیدی عددی را بعد از دستور بنویسید. مثال:\n/${command} 123456`);
      const user = findUser(db, Number(id));
      await ctx.reply(user ? changeBan(ctx, user, command === 'ban') : NOT_FOUND);
    });
  }

  customers.command('help', async (ctx) => {
    const lines = ['/start نمایش منو', '/help راهنمای دستورها'];
    if (ctx.user.role !== 'customer') {
      lines.push('/cancel لغو کار نیمه‌تمام', '/stats آمار امروز', '/user 123456 مشخصات مشتری', '/ban 123456 مسدود کردن', '/unban 123456 رفع مسدودی');
    }
    await ctx.reply(`دستورها:\n\n${lines.map((line) => RLM + line).join('\n')}`);
  });

  // The panel button comes after this, so it must not be read as an answer.
  const answers = (ctx, step) => ctx.user.pending_step?.startsWith(step) && ctx.message.text !== buttons.panel.label;

  staff.on('message').filter((ctx) => answers(ctx, 'find_customer'), async (ctx) => {
    const matches = ctx.message.text ? find(ctx.message.text) : [];
    if (matches.length) return showMatches(ctx, matches);
    setPendingStep(db, ctx.from.id, 'find_customer');
    await ctx.reply(`${NOT_FOUND}\n${ASK_CUSTOMER}`);
  });

  owner.on('message').filter((ctx) => answers(ctx, 'customer_discount:'), async (ctx) => {
    const id = Number(ctx.user.pending_step.split(':')[1]);
    const text = toLatinDigits(ctx.message.text ?? '').replace(/[%٪\s]/g, '');
    if (!/^\d{1,2}$/.test(text)) {
      setPendingStep(db, ctx.from.id, ctx.user.pending_step);
      return ctx.reply('یک عدد از 0 تا 99 بفرستید.');
    }
    audit(db, ctx.from.id, 'personal_discount', `user:${id}`, String(findUser(db, id).personal_discount), String(Number(text)));
    setPersonalDiscount(db, id, Number(text));
    await send(ctx, ...customerScreen(ctx, id, 'تخفیف شخصی ذخیره شد.\n\n'));
  });

  return customers;
}
