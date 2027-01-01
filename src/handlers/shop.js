import { Composer, InlineKeyboard } from 'grammy';
import { getPlan, getService, listPlans, listServices } from '../repositories/catalog.js';
import { createOrder } from '../repositories/orders.js';
import { getSetting } from '../repositories/settings.js';
import { formatCardNumber } from '../utils/card.js';
import { discountedPrice, formatPrice } from '../utils/money.js';
import { alert, edit, RLM, send } from '../utils/telegram.js';
import { iranTime } from '../utils/time.js';
import { buttons, onButton } from './menu.js';

const OUT_OF_STOCK = 'ناموجود است.';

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
  const discountFor = (ctx, plan) =>
    plan.salesman_discount && ctx.user.salesman_level ? salesmanLevels[ctx.user.salesman_level - 1].discount : 0;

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
    for (const plan of listPlans(db, service.id)) {
      const price = discountedPrice(plan.price, discountFor(ctx, plan));
      addItem(keyboard, `${plan.name} | ${formatPrice(price)}`, plan.in_stock, `plan:${plan.id}`);
    }
    await edit(ctx, `پلن‌های ${service.name}:`, keyboard.text('بازگشت', 'services'));
  });

  shop.callbackQuery(/^plan:(\d+)$/, async (ctx) => {
    const plan = getPlan(db, Number(ctx.match[1]));
    if (!plan?.in_stock) return alert(ctx, OUT_OF_STOCK);
    const card = getSetting(db, 'card');
    if (!card) return alert(ctx, 'فعلا پرداخت ممکن نیست. لطفا بعدا دوباره امتحان کنید.');

    const order = createOrder(db, { userId: ctx.from.id, plan, discount: discountFor(ctx, plan), card });
    if (order.status === 'RECEIPT_SUBMITTED') {
      return alert(ctx, `رسید سفارش ${order.tracking_number} در انتظار بررسی است. بعد از بررسی می‌توانید دوباره خرید کنید.`);
    }
    await send(ctx, orderText(order), new InlineKeyboard().copyText('کپی شماره کارت', order.card_number));
  });

  return shop;
}
