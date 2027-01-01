import { Composer, InlineKeyboard } from 'grammy';
import { getApp, listVisibleApps } from '../repositories/apps.js';
import { DEVICES, sendTutorial } from '../services/tutorials.js';
import { alert, answer, edit, RLM, send } from '../utils/telegram.js';
import { buttons, onButton } from './menu.js';

export function createTutorials(db) {
  const tutorials = new Composer();

  function devicesScreen() {
    const keyboard = new InlineKeyboard();
    for (const [device, label] of Object.entries(DEVICES)) keyboard.text(label, `tutorial:device:${device}`).row();
    return ['دستگاه خود را انتخاب کنید:', keyboard];
  }

  onButton(tutorials, buttons.tutorial, (ctx) => send(ctx, ...devicesScreen()));
  tutorials.callbackQuery('tutorial:devices', (ctx) => edit(ctx, ...devicesScreen()));

  tutorials.callbackQuery(/^tutorial:device:(android|ios|windows)$/, async (ctx) => {
    const device = ctx.match[1];
    const apps = listVisibleApps(db, device);
    if (!apps.length) return alert(ctx, 'هنوز آموزشی برای این دستگاه نداریم.');
    const keyboard = new InlineKeyboard();
    for (const app of apps) keyboard.text(RLM + app.name, `tutorial:app:${app.id}`).row();
    await edit(ctx, `برنامه‌های ${DEVICES[device]}:`, keyboard.text('بازگشت', 'tutorial:devices'));
  });

  tutorials.callbackQuery(/^tutorial:app:(\d+)$/, async (ctx) => {
    const app = getApp(db, Number(ctx.match[1]));
    if (!app?.visible) return alert(ctx, 'این آموزش دیگر در دسترس نیست.');
    await answer(ctx);
    await sendTutorial(ctx.api, ctx.chat.id, app);
  });

  return tutorials;
}
