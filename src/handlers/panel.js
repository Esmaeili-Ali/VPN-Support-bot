import { Composer, InlineKeyboard } from 'grammy';
import { audit } from '../repositories/audit.js';
import {
  addPlan,
  addService,
  addUrls,
  deletePlan,
  deleteService,
  getPlan,
  getService,
  listPlans,
  listServices,
  renamePlan,
  renameService,
  setPlanAvailable,
  setPlanPrice,
  setSalesmanDiscount,
  setServiceAvailable,
} from '../repositories/catalog.js';
import { countWaitingReceipts } from '../repositories/orders.js';
import { getSetting, saveSetting } from '../repositories/settings.js';
import { countTickets } from '../repositories/tickets.js';
import { countPendingPromotions, setPendingStep } from '../repositories/users.js';
import { formatCardNumber, parseCardNumber } from '../utils/card.js';
import { formatPrice, parsePrice } from '../utils/money.js';
import { alert, edit, isUrl, parseName, RLM, send } from '../utils/telegram.js';
import { buttons, onButton } from './menu.js';

const GONE = 'این مورد دیگر وجود ندارد.';
const BAD_NAME = 'نام باید یک خط و حداکثر 40 حرف باشد. دوباره بفرستید.';
const NAME_TAKEN = 'این نام قبلا ثبت شده است. نام دیگری بفرستید.';
const BAD_PRICE = 'قیمت باید یک عدد به تومان باشد، مثل 180000. دوباره بفرستید.';

export function createPanel(db) {
  const panel = new Composer();
  const staff = panel.filter((ctx) => ctx.user.role !== 'customer');

  // Screens return [text, keyboard].

  function panelScreen(ctx) {
    const keyboard = new InlineKeyboard()
      .text(`رسیدهای در انتظار (${countWaitingReceipts(db)})`, 'review:list')
      .row()
      .text(`پشتیبانی (${countTickets(db, 'waiting')} منتظر)`, 'support:desk')
      .row()
      .text('سرویس‌ها و پلن‌ها', 'admin:services')
      .text('مشتریان', 'customer:find')
      .row()
      .text('آموزش‌ها', 'apps:devices')
      .text('پیام همگانی', 'broadcast:new')
      .row()
      .text('تخفیف‌ها', 'offers:list')
      .text('کارت بانکی', 'admin:card');
    if (ctx.user.role === 'owner') {
      keyboard
        .row()
        .text('مدیران', 'team:admins')
        .text('فروشندگان', 'team:salesmen')
        .row()
        .text(`ارتقاهای در انتظار (${countPendingPromotions(db)})`, 'team:promotions')
        .row()
        .text('هشدارهای موجودی', 'alerts:list')
        .row()
        .text('تغییر متن خوش آمدگویی', 'admin:welcome');
    }
    return ['پنل مدیریت:', keyboard];
  }

  function cardScreen(notice = '') {
    const card = getSetting(db, 'card');
    const text = card
      ? `کارت فعلی:\n${formatCardNumber(card.number)}\nبه نام ${card.holder}`
      : 'هنوز کارتی ثبت نشده است. تا وقتی کارت ثبت نشود، کسی نمی‌تواند خرید کند.';
    return [notice + text, new InlineKeyboard().text('تغییر کارت', 'admin:edit_card').row().text('بازگشت', 'admin:panel')];
  }

  function servicesScreen(notice = '') {
    const keyboard = new InlineKeyboard();
    for (const { id, name, in_stock: inStock } of listServices(db)) {
      keyboard.text(`${RLM}${name}${inStock ? '' : ' (ناموجود)'}`, `admin:service:${id}`).row();
    }
    keyboard.text('افزودن سرویس', 'admin:add_service').row().text('بازگشت', 'admin:panel');
    return [`${notice}سرویس‌ها:`, keyboard];
  }

  function serviceScreen(id, notice = '') {
    const service = getService(db, id);
    const keyboard = new InlineKeyboard();
    for (const plan of listPlans(db, id)) {
      keyboard
        .text(`${RLM}${plan.name} | ${formatPrice(plan.price)} | ${plan.stock} لینک`, `admin:plan:${plan.id}`)
        .row();
    }
    keyboard
      .text('افزودن پلن', `admin:add_plan:${id}`)
      .row()
      .text('تغییر نام', `admin:rename_service:${id}`)
      .text(service.available ? 'ناموجود کردن' : 'موجود کردن', `admin:service_on:${id}:${service.available ? 0 : 1}`)
      .row()
      .text('حذف سرویس', `admin:delete_service:${id}`)
      .danger()
      .row()
      .text('بازگشت', 'admin:services');
    const status = service.available ? 'روشن' : 'خاموش (همه پلن‌ها ناموجود نشان داده می‌شوند)';
    return [`${notice}سرویس: ${service.name}\nوضعیت: ${status}\nلینک فروخته‌نشده: ${service.stock}`, keyboard];
  }

  function planScreen(id, notice = '') {
    const plan = getPlan(db, id);
    let status = 'موجود';
    if (!plan.available) status = 'ناموجود (دستی)';
    else if (!plan.service_available) status = 'ناموجود (سرویس خاموش است)';
    else if (!plan.stock) status = 'ناموجود (لینکی ندارد)';

    const keyboard = new InlineKeyboard()
      .text('افزودن لینک', `admin:add_urls:${id}`)
      .row()
      .text('تغییر قیمت', `admin:price:${id}`)
      .text('تغییر نام', `admin:rename_plan:${id}`)
      .row()
      .text(plan.available ? 'ناموجود کردن' : 'موجود کردن', `admin:plan_on:${id}:${plan.available ? 0 : 1}`)
      .row()
      .text(
        plan.salesman_discount ? 'خاموش کردن تخفیف فروشنده' : 'روشن کردن تخفیف فروشنده',
        `admin:discount_on:${id}:${plan.salesman_discount ? 0 : 1}`,
      )
      .row()
      .text('حذف پلن', `admin:delete_plan:${id}`)
      .danger()
      .row()
      .text('بازگشت', `admin:service:${plan.service_id}`);
    return [
      `${notice}سرویس: ${plan.service_name}\nپلن: ${plan.name}\nقیمت: ${formatPrice(plan.price)}\n` +
        `وضعیت: ${status}\nتخفیف فروشنده: ${plan.salesman_discount ? 'روشن' : 'خاموش'}\nلینک فروخته‌نشده: ${plan.stock}`,
      keyboard,
    ];
  }

  // The counts travel with the proceed button, so nobody deletes more than the warning said.
  const confirmScreen = (text, proceed, cancel) => [
    text,
    new InlineKeyboard().text('ادامه و حذف', proceed).danger().text('انصراف', cancel),
  ];

  function confirmDeletePlan({ id, name, stock }) {
    const text = stock
      ? `⚠️ پلن «${name}» هنوز ${stock} لینک فروخته‌نشده دارد!\nبا ادامه دادن، پلن و این لینک‌ها برای همیشه حذف می‌شوند.`
      : `پلن «${name}» حذف شود؟`;
    return confirmScreen(text, `admin:delete_plan:${id}:${stock}`, `admin:plan:${id}`);
  }

  function confirmDeleteService({ id, name, stock, plan_count: plans }) {
    const text = stock
      ? `⚠️ سرویس «${name}» هنوز ${stock} لینک فروخته‌نشده دارد!\nبا ادامه دادن، سرویس، ${plans} پلن آن و این لینک‌ها برای همیشه حذف می‌شوند.`
      : `سرویس «${name}» و ${plans} پلن آن حذف شود؟`;
    return confirmScreen(text, `admin:delete_service:${id}:${plans}-${stock}`, `admin:service:${id}`);
  }

  // Handles admin:<action>:<id>[:<value>] after checking that the item still exists.
  function on(action, getItem, handler) {
    staff.callbackQuery(new RegExp(`^admin:${action}:(\\d+)(?::([\\d-]+))?$`), async (ctx) => {
      const item = getItem(db, Number(ctx.match[1]));
      if (!item) return alert(ctx, GONE);
      await handler(ctx, item, ctx.match[2]);
    });
  }

  async function ask(ctx, step, question, back) {
    setPendingStep(db, ctx.from.id, step);
    await edit(ctx, question, new InlineKeyboard().text('انصراف', back));
  }

  onButton(staff, buttons.panel, (ctx) => send(ctx, ...panelScreen(ctx)));
  staff.callbackQuery('admin:panel', (ctx) => edit(ctx, ...panelScreen(ctx)));
  staff.callbackQuery('admin:services', (ctx) => edit(ctx, ...servicesScreen()));
  staff.callbackQuery('admin:card', (ctx) => edit(ctx, ...cardScreen()));
  staff.callbackQuery('admin:edit_card', (ctx) =>
    ask(ctx, 'card', 'شماره کارت و نام صاحب کارت را در دو خط بفرستید.', 'admin:card'),
  );
  staff.callbackQuery('admin:add_service', (ctx) =>
    ask(ctx, 'add_service', 'نام سرویس جدید را بفرستید.', 'admin:services'),
  );

  on('service', getService, (ctx, { id }) => edit(ctx, ...serviceScreen(id)));
  on('rename_service', getService, (ctx, { id, name }) =>
    ask(ctx, `rename_service:${id}`, `نام جدید سرویس «${name}» را بفرستید.`, `admin:service:${id}`),
  );
  on('add_plan', getService, (ctx, { id }) =>
    ask(ctx, `add_plan:${id}`, 'نام و قیمت پلن را در دو خط بفرستید. مثال:\n\n10GB\n180000', `admin:service:${id}`),
  );
  on('service_on', getService, (ctx, { id }, value) => {
    setServiceAvailable(db, id, value === '1' ? 1 : 0);
    return edit(ctx, ...serviceScreen(id));
  });
  on('delete_service', getService, (ctx, service, seen) => {
    if (seen !== `${service.plan_count}-${service.stock}`) return edit(ctx, ...confirmDeleteService(service));
    deleteService(db, service.id);
    return edit(ctx, ...servicesScreen(`سرویس «${service.name}» حذف شد.\n\n`));
  });

  on('plan', getPlan, (ctx, { id }) => edit(ctx, ...planScreen(id)));
  on('rename_plan', getPlan, (ctx, { id, name }) =>
    ask(ctx, `rename_plan:${id}`, `نام جدید پلن «${name}» را بفرستید.`, `admin:plan:${id}`),
  );
  on('price', getPlan, (ctx, { id, name }) =>
    ask(ctx, `price:${id}`, `قیمت جدید پلن «${name}» را به تومان بفرستید.`, `admin:plan:${id}`),
  );
  on('add_urls', getPlan, (ctx, { id, name }) =>
    ask(ctx, `add_urls:${id}`, `لینک‌های پلن «${name}» را بفرستید، هر لینک در یک خط.`, `admin:plan:${id}`),
  );
  on('plan_on', getPlan, (ctx, { id }, value) => {
    setPlanAvailable(db, id, value === '1' ? 1 : 0);
    return edit(ctx, ...planScreen(id));
  });
  on('discount_on', getPlan, (ctx, { id }, value) => {
    setSalesmanDiscount(db, id, value === '1' ? 1 : 0);
    return edit(ctx, ...planScreen(id));
  });
  on('delete_plan', getPlan, (ctx, plan, seen) => {
    if (seen !== String(plan.stock)) return edit(ctx, ...confirmDeletePlan(plan));
    deletePlan(db, plan.id);
    return edit(ctx, ...serviceScreen(plan.service_id, `پلن «${plan.name}» حذف شد.\n\n`));
  });

  // What to do with the text sent after a question. A plain string means: explain and ask again.
  const answers = {
    card(text, _id, actorId) {
      const [numberText, holder, ...rest] = text.trim().split(/\s*\n\s*/);
      if (!holder || rest.length) return 'شماره کارت و نام صاحب کارت را در دو خط جدا بفرستید.';
      const number = parseCardNumber(numberText);
      if (!number) return 'شماره کارت درست نیست. 16 رقم کارت را دوباره بررسی کنید و بفرستید.';
      if (!parseName(holder)) return BAD_NAME;
      const old = getSetting(db, 'card');
      audit(db, actorId, 'card', 'bank_card', old ? `${old.number} ${old.holder}` : null, `${number} ${holder}`);
      saveSetting(db, 'card', { number, holder });
      return cardScreen('کارت تغییر کرد.\n\n');
    },
    add_service(text) {
      const name = parseName(text);
      if (!name) return BAD_NAME;
      return addService(db, name) ? servicesScreen('سرویس اضافه شد.\n\n') : NAME_TAKEN;
    },
    rename_service(text, id) {
      const name = parseName(text);
      if (!name) return BAD_NAME;
      return renameService(db, id, name) ? serviceScreen(id, 'نام تغییر کرد.\n\n') : NAME_TAKEN;
    },
    add_plan(text, id) {
      const [name, price, ...rest] = text.trim().split(/\s*\n\s*/);
      if (!price || rest.length) return 'نام و قیمت را در دو خط جدا بفرستید. مثال:\n\n10GB\n180000';
      if (!parseName(name)) return BAD_NAME;
      if (!parsePrice(price)) return BAD_PRICE;
      return addPlan(db, id, name, parsePrice(price)) ? serviceScreen(id, 'پلن اضافه شد.\n\n') : NAME_TAKEN;
    },
    rename_plan(text, id) {
      const name = parseName(text);
      if (!name) return BAD_NAME;
      return renamePlan(db, id, name) ? planScreen(id, 'نام تغییر کرد.\n\n') : NAME_TAKEN;
    },
    price(text, id, actorId) {
      const price = parsePrice(text);
      if (!price) return BAD_PRICE;
      audit(db, actorId, 'price', `plan:${id}`, String(getPlan(db, id).price), String(price));
      setPlanPrice(db, id, price);
      return planScreen(id, 'قیمت تغییر کرد.\n\n');
    },
    add_urls(text, id) {
      const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
      const urls = lines.filter(isUrl);
      const added = addUrls(db, id, urls);
      return (
        `اضافه شد: ${added}\nتکراری: ${urls.length - added}\nنامعتبر: ${lines.length - urls.length}\n\n` +
        'اگر لینک دیگری دارید بفرستید.'
      );
    },
  };
  const stepOf = (ctx) => ctx.user.pending_step?.split(':') ?? [];

  staff.on('message').filter((ctx) => Object.hasOwn(answers, stepOf(ctx)[0]), async (ctx) => {
    const [action, idText] = stepOf(ctx);
    const id = Number(idText);
    const onService = ['rename_service', 'add_plan'].includes(action);
    if (idText && !(onService ? getService : getPlan)(db, id)) return ctx.reply(GONE);

    const { text } = ctx.message;
    const answer =
      !text || text.startsWith('/')
        ? 'فقط متن قابل قبول است. دوباره بفرستید.'
        : answers[action](text, id, ctx.from.id);
    if (typeof answer !== 'string') return send(ctx, ...answer);

    // Long URL lists arrive as several messages, so add_urls also keeps listening here.
    setPendingStep(db, ctx.from.id, ctx.user.pending_step);
    let back = action === 'card' ? 'admin:card' : 'admin:services';
    if (idText) back = `admin:${onService ? 'service' : 'plan'}:${id}`;
    await send(ctx, answer, new InlineKeyboard().text('بازگشت', back));
  });

  return panel;
}
