import { Composer, InlineKeyboard } from 'grammy';
import { getPlan, getService, listPlans, listServices } from '../repositories/catalog.js';
import { getActiveOffer } from '../repositories/offers.js';
import { createOrder } from '../repositories/orders.js';
import { getSetting } from '../repositories/settings.js';
import { discountFor } from '../services/discounts.js';
import { formatCardNumber } from '../utils/card.js';
import { discountedPrice, formatPrice } from '../utils/money.js';
import { alert, edit, RLM, send } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';
import { buttons, onButton } from './menu.js';

const OUT_OF_STOCK = 'ناموجود است.';

function offerText(offer) {
  const name = `🎉 ${offer.name ?? 'تخفیف ویژه'}`;
  if (!offer.ends_at) return `${name}\n\n`;
  const { persianDate, time } = iranTime(offer.ends_at);
  return `${name}\nتا ${persianDate} ساعت ${time}\n\n`;
}

function addItem(keyboard, label, inStock, data) {
  const text = RLM + (inStock ? label : `${label} (ناموجود)`);
  keyboard.text({ text, style: inStock ? undefined : 'danger' }, data).row();
}

const orderText = (order) => `سفارش شما ثبت شد.

شماره پیگیری: ${order.tracking_number}
سرویس: ${order.service}
پلن: ${order.plan}
${order.discount_percent ? `قیمت اصلی: ${formatPrice(order.original_price)}\nتخفیف: ${order.discount_percent}%\n` : ''}مبلغ: ${formatPrice(order.price)}

مبلغ را به این کارت واریز کنید:
${formatCardNumber(order.card_number)}
به نام ${order.card_holder}

سپس عکس رسید را تا ساعت ${iranTime(order.expires_at).time} همین‌جا بفرستید. بعد از این ساعت، سفارش منقضی می‌شود.`;

export function createShop(db, salesmanLevels) {
  const shop = new Composer();

  function servicesScreen() {
    const keyboard = new InlineKeyboard();
    for (const service of listServices(db)) {
      addItem(keyboard, service.name, service.in_stock, `service:${service.id}`);
    }
    return ['سرویس مورد نظر را انتخاب کنید:', keyboard];
  }

  onButton(shop, buttons.buy, (ctx) => send(ctx, ...servicesScreen()));
  shop.callbackQuery('services', (ctx) => edit(ctx, ...servicesScreen()));

  shop.callbackQuery(/^service:(\d+)$/, async (ctx) => {
    const service = getService(db, Number(ctx.match[1]));
    if (!service?.plan_count) return alert(ctx, OUT_OF_STOCK);

    const keyboard = new InlineKeyboard();
    const plans = listPlans(db, service.id);
    const offer = getActiveOffer(db);
    for (const plan of plans) {
      const { percent } = discountFor(ctx.user, plan, salesmanLevels, offer);
      const label = `${plan.name} | ${formatPrice(discountedPrice(plan.price, percent))}`;
      addItem(keyboard, percent ? `${label} | ${percent}% تخفیف` : label, plan.in_stock, `plan:${plan.id}`);
    }
    const hasOffer = offer && (offer.all_plans || plans.some((plan) => offer.planIds.includes(plan.id)));
    await edit(ctx, `${hasOffer ? offerText(offer) : ''}پلن‌های ${service.name}:`, keyboard.text('بازگشت', 'services'));
  });

  shop.callbackQuery(/^plan:(\d+)$/, async (ctx) => {
    const plan = getPlan(db, Number(ctx.match[1]));
    if (!plan?.in_stock) return alert(ctx, OUT_OF_STOCK);
    const card = getSetting(db, 'card');
    if (!card) return alert(ctx, 'فعلا پرداخت ممکن نیست. لطفا بعدا دوباره امتحان کنید.');

    const discount = discountFor(ctx.user, plan, salesmanLevels, getActiveOffer(db));
    const order = createOrder(db, { userId: ctx.from.id, plan, discount, card });
    if (order.status === 'RECEIPT_SUBMITTED') {
      return alert(ctx, `رسید سفارش ${order.tracking_number} در انتظار بررسی است. بعد از بررسی می‌توانید دوباره خرید کنید.`);
    }
    await send(ctx, orderText(order), new InlineKeyboard().copyText('کپی شماره کارت', order.card_number));
  });

  return shop;
}
