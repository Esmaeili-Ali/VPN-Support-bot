import { Composer, InlineKeyboard } from 'grammy';
import { getPlan, getService, listPlans, listServices } from '../repositories/catalog.js';
import { formatPrice } from '../utils/money.js';
import { alert, edit, RLM, send } from '../utils/telegram.js';
import { buttons, onButton } from './menu.js';

const OUT_OF_STOCK = 'ناموجود است.';

function addItem(keyboard, label, inStock, data) {
  const text = RLM + (inStock ? label : `${label} (ناموجود)`);
  keyboard.text({ text, style: inStock ? undefined : 'danger' }, data).row();
}

export function createShop(db) {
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
    for (const plan of listPlans(db, service.id)) {
      addItem(keyboard, `${plan.name} | ${formatPrice(plan.price)}`, plan.in_stock, `plan:${plan.id}`);
    }
    await edit(ctx, `پلن‌های ${service.name}:`, keyboard.text('بازگشت', 'services'));
  });

  shop.callbackQuery(/^plan:(\d+)$/, async (ctx) => {
    const plan = getPlan(db, Number(ctx.match[1]));
    await alert(ctx, plan?.in_stock ? 'خرید این پلن به‌زودی فعال می‌شود.' : OUT_OF_STOCK);
  });

  return shop;
}
