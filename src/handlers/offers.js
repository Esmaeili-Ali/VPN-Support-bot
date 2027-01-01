import { Composer, InlineKeyboard } from 'grammy';
import { audit } from '../repositories/audit.js';
import { getPlan, listPlans, listServices } from '../repositories/catalog.js';
import {
  addOffer,
  deleteOffer,
  disableOffer,
  enableOffer,
  getOffer,
  listOffers,
  offerState,
  setAllPlans,
  setOfferField,
  togglePlan,
} from '../repositories/offers.js';
import { setPendingStep } from '../repositories/users.js';
import { toLatinDigits } from '../utils/money.js';
import { alert, edit, parseName, RLM, send } from '../utils/telegram.js';
import { iranTime, parsePersianDateTime } from '../utils/time.js';

const GONE = 'این تخفیف دیگر وجود ندارد.';
const SWITCH_OFF_FIRST = 'این تخفیف روشن است. اول آن را خاموش کنید و بعد تغییر دهید.';
const STATES = { OFF: 'خاموش', SCHEDULED: 'منتظر شروع', ACTIVE: 'فعال', ENDED: 'تمام شده' };
const DATE_HELP = 'تاریخ و ساعت را به وقت ایران بفرستید. مثال:\n1405/10/20 23:59';

// What staff can edit, and how to read their answer. read returns undefined if it is not valid.
const FIELDS = {
  percent: {
    label: 'درصد',
    ask: 'درصد تخفیف را بفرستید، از 1 تا 99.',
    read: (text) => {
      const digits = toLatinDigits(text).replace(/[%٪\s]/g, '');
      return /^[1-9]\d?$/.test(digits) ? Number(digits) : undefined;
    },
  },
  name: { label: 'نام', ask: 'نام تخفیف را بفرستید، مثلا «تخفیف زمستانی».', read: (text) => parseName(text) ?? undefined },
  starts_at: { label: 'شروع', ask: DATE_HELP, read: parsePersianDateTime },
  ends_at: { label: 'پایان', ask: DATE_HELP, read: parsePersianDateTime },
};

const dateTime = (date) => {
  const { persianDate, time } = iranTime(date);
  return `${persianDate} ساعت ${time}`;
};
const title = (offer) => `${offer.name ?? 'بدون نام'}، ${offer.percent}%`;

export function createOffers(db) {
  const offers = new Composer();
  const staff = offers.filter((ctx) => ctx.user.role !== 'customer');

  function listScreen(notice = '') {
    const keyboard = new InlineKeyboard();
    const items = listOffers(db);
    for (const offer of items) keyboard.text(`${RLM}${title(offer)} | ${STATES[offerState(offer)]}`, `offers:view:${offer.id}`).row();
    keyboard.text('تخفیف جدید', 'offers:new').row().text('بازگشت', 'admin:panel');
    return [`${notice}${items.length ? 'تخفیف‌ها:' : 'هنوز تخفیفی نساخته‌اید.'}`, keyboard];
  }

  function offerScreen(id, notice = '') {
    const offer = getOffer(db, id);
    const state = offerState(offer);
    const on = state !== 'OFF';
    const planNames = offer.planIds.map((planId) => getPlan(db, planId)).map((plan) => `${plan.service_name}، ${plan.name}`);
    const lines = [
      `${notice}نام: ${offer.name ?? 'ندارد'}`,
      `درصد: ${offer.percent}%`,
      `شروع: ${offer.starts_at ? dateTime(offer.starts_at) : 'همان لحظه روشن کردن'}`,
      `پایان: ${offer.ends_at ? dateTime(offer.ends_at) : 'تا وقتی خاموش شود'}`,
      `پلن‌ها: ${offer.all_plans ? 'همه' : planNames.join(' - ') || 'هنوز انتخاب نشده'}`,
      `وضعیت: ${STATES[state]}`,
    ];
    const keyboard = new InlineKeyboard();
    if (!on) {
      keyboard
        .text('درصد', `offers:edit:${id}:percent`)
        .text('نام', `offers:edit:${id}:name`)
        .row()
        .text('شروع', `offers:edit:${id}:starts_at`)
        .text('پایان', `offers:edit:${id}:ends_at`)
        .row()
        .text('پلن‌ها', `offers:plans:${id}`)
        .row()
        .text('روشن کردن', `offers:on:${id}`)
        .success()
        .text('حذف', `offers:delete:${id}`)
        .danger();
    } else {
      lines.push('', 'برای تغییر، اول تخفیف را خاموش کنید.');
      keyboard.text('خاموش کردن', `offers:off:${id}`).danger();
    }
    return [lines.join('\n'), keyboard.row().text('بازگشت', 'offers:list')];
  }

  function plansScreen(id) {
    const offer = getOffer(db, id);
    const mark = (chosen) => (chosen ? '✅' : '▫️');
    const keyboard = new InlineKeyboard().text(`${mark(offer.all_plans)} همه پلن‌ها`, `offers:all:${id}`).row();
    for (const plan of listServices(db).flatMap((service) => listPlans(db, service.id))) {
      keyboard.text(`${RLM}${mark(offer.planIds.includes(plan.id))} ${plan.service_name} | ${plan.name}`, `offers:plan:${id}:${plan.id}`).row();
    }
    return ['تخفیف روی کدام پلن‌ها باشد؟', keyboard.text('بازگشت', `offers:view:${id}`)];
  }

  // Handles offers:<action>:<id>[:<value>]. Editing actions are refused while the offer is on.
  function on(action, handler, { editing = false } = {}) {
    staff.callbackQuery(new RegExp(`^offers:${action}:(\\d+)(?::(\\w+))?$`), async (ctx) => {
      const offer = getOffer(db, Number(ctx.match[1]));
      if (!offer) return alert(ctx, GONE);
      if (editing && offer.enabled_at) return alert(ctx, SWITCH_OFF_FIRST);
      await handler(ctx, offer, ctx.match[2]);
    });
  }
  const editing = { editing: true };

  staff.callbackQuery('offers:list', (ctx) => edit(ctx, ...listScreen()));
  staff.callbackQuery('offers:new', async (ctx) => {
    setPendingStep(db, ctx.from.id, 'offer_new');
    await edit(ctx, FIELDS.percent.ask, new InlineKeyboard().text('انصراف', 'offers:list'));
  });
  on('view', (ctx, { id }) => edit(ctx, ...offerScreen(id)));

  on(
    'edit',
    async (ctx, offer, field) => {
      if (!Object.hasOwn(FIELDS, field)) return alert(ctx, GONE);
      setPendingStep(db, ctx.from.id, `offer_edit:${offer.id}:${field}`);
      const keyboard = new InlineKeyboard();
      if (field !== 'percent' && offer[field]) keyboard.text(`حذف ${FIELDS[field].label}`, `offers:clear:${offer.id}:${field}`).danger();
      await edit(ctx, FIELDS[field].ask, keyboard.text('انصراف', `offers:view:${offer.id}`));
    },
    editing,
  );
  on(
    'clear',
    async (ctx, { id }, field) => {
      if (!Object.hasOwn(FIELDS, field) || field === 'percent') return alert(ctx, GONE);
      setOfferField(db, id, field, null);
      await edit(ctx, ...offerScreen(id, 'حذف شد.\n\n'));
    },
    editing,
  );

  on('plans', (ctx, { id }) => edit(ctx, ...plansScreen(id)), editing);
  on(
    'all',
    (ctx, { id }) => {
      setAllPlans(db, id);
      return edit(ctx, ...plansScreen(id));
    },
    editing,
  );
  on(
    'plan',
    async (ctx, { id }, planId) => {
      if (!getPlan(db, Number(planId))) return alert(ctx, 'این پلن دیگر وجود ندارد.');
      togglePlan(db, id, Number(planId));
      await edit(ctx, ...plansScreen(id));
    },
    editing,
  );

  on('on', async (ctx, offer) => {
    const problem = enableOffer(db, offer.id);
    if (problem?.reason === 'dates') return alert(ctx, 'تاریخ پایان گذشته است یا قبل از شروع است.');
    if (problem?.reason === 'plans') return alert(ctx, 'اول حداقل یک پلن انتخاب کنید.');
    if (problem) return alert(ctx, `با تخفیف «${title(problem.other)}» هم‌زمان می‌شود. در هر لحظه فقط یک تخفیف می‌تواند فعال باشد.`);
    audit(db, ctx.from.id, 'offer_on', `offer:${offer.id}`, null, `${offer.percent}%`);
    await edit(ctx, ...offerScreen(offer.id));
  });
  on('off', async (ctx, { id, percent }) => {
    if (disableOffer(db, id)) audit(db, ctx.from.id, 'offer_off', `offer:${id}`, `${percent}%`, null);
    await edit(ctx, ...offerScreen(id));
  });
  on(
    'delete',
    async (ctx, { id }, confirmed) => {
      if (confirmed !== 'yes') {
        const keyboard = new InlineKeyboard().text('حذف شود', `offers:delete:${id}:yes`).danger().text('انصراف', `offers:view:${id}`);
        return edit(ctx, 'این تخفیف حذف شود؟ سفارش‌های قبلی تغییر نمی‌کنند.', keyboard);
      }
      deleteOffer(db, id);
      await edit(ctx, ...listScreen('تخفیف حذف شد.\n\n'));
    },
    editing,
  );

  staff.on('message').filter((ctx) => ctx.user.pending_step?.startsWith('offer_'), async (ctx) => {
    const [step, idText, field = 'percent'] = ctx.user.pending_step.split(':');
    const offer = step === 'offer_new' ? undefined : getOffer(db, Number(idText));
    if (step !== 'offer_new' && !offer) return ctx.reply(GONE);

    const { text } = ctx.message;
    const value = text && !text.startsWith('/') ? FIELDS[field].read(text) : undefined;
    if (value === undefined) {
      setPendingStep(db, ctx.from.id, ctx.user.pending_step);
      const back = offer ? `offers:view:${offer.id}` : 'offers:list';
      return send(ctx, `درست نیست.\n\n${FIELDS[field].ask}`, new InlineKeyboard().text('انصراف', back));
    }
    if (!offer) return send(ctx, ...offerScreen(addOffer(db, value).id, 'تخفیف ساخته شد و فعلا خاموش است.\n\n'));
    if (!setOfferField(db, offer.id, field, value)) return send(ctx, ...offerScreen(offer.id, `${SWITCH_OFF_FIRST}\n\n`));
    await send(ctx, ...offerScreen(offer.id, 'ذخیره شد.\n\n'));
  });

  return offers;
}
