import { Composer, InlineKeyboard } from 'grammy';
import {
  addApp,
  deleteApp,
  getApp,
  listApps,
  moveApp,
  renameApp,
  setAppPart,
  setAppVisible,
} from '../repositories/apps.js';
import { setPendingStep } from '../repositories/users.js';
import { DEVICES, MAX_PART, PARTS, sendTutorial } from '../services/tutorials.js';
import { alert, answer, edit, isUrl, parseName, RLM, send } from '../utils/telegram.js';

const GONE = 'این برنامه دیگر وجود ندارد.';
const BAD_NAME = 'نام باید یک خط و حداکثر 40 حرف باشد. دوباره بفرستید.';
const NAME_TAKEN = 'این نام برای این دستگاه قبلا ثبت شده است. نام دیگری بفرستید.';
const STEP = /^app_(add|rename|part):(\w+)(?::(\w+))?$/;

export function createApps(db) {
  const apps = new Composer();
  const staff = apps.filter((ctx) => ctx.user.role !== 'customer');

  function devicesScreen() {
    const keyboard = new InlineKeyboard();
    for (const [device, label] of Object.entries(DEVICES)) {
      keyboard.text(`${label} (${listApps(db, device).length})`, `apps:device:${device}`).row();
    }
    return ['آموزش‌ها\n\nدستگاه را انتخاب کنید:', keyboard.text('بازگشت', 'admin:panel')];
  }

  function deviceScreen(device, notice = '') {
    const keyboard = new InlineKeyboard();
    for (const app of listApps(db, device)) {
      keyboard.text(`${RLM}${app.name}${app.visible ? '' : ' (مخفی)'}`, `apps:app:${app.id}`).row();
    }
    keyboard.text('افزودن برنامه', `apps:add:${device}`).row().text('بازگشت', 'apps:devices');
    return [`${notice}برنامه‌های ${DEVICES[device]}:`, keyboard];
  }

  function appScreen(id, notice = '') {
    const app = getApp(db, id);
    const keyboard = new InlineKeyboard();
    Object.entries(PARTS).forEach(([part, label], index) => {
      keyboard.text(`${app[part] ? '✅' : '➕'} ${label}`, `apps:part:${id}:${part}`);
      if (index % 2) keyboard.row();
    });
    keyboard
      .text('پیش‌نمایش', `apps:preview:${id}`)
      .text(app.visible ? 'مخفی کردن' : 'نمایش', `apps:visible:${id}:${app.visible ? 0 : 1}`)
      .row()
      .text('بالاتر', `apps:move:${id}:up`)
      .text('پایین‌تر', `apps:move:${id}:down`)
      .row()
      .text('تغییر نام', `apps:rename:${id}`)
      .text('حذف', `apps:delete:${id}`)
      .danger()
      .row()
      .text('بازگشت', `apps:device:${app.device}`);
    const place = listApps(db, app.device).findIndex((item) => item.id === id) + 1;
    return [
      `${notice}برنامه: ${app.name}\nدستگاه: ${DEVICES[app.device]}\nجایگاه: ${place}\n` +
        `وضعیت: ${app.visible ? 'کاربران آن را می‌بینند' : 'مخفی'}\n\nبرای پر کردن یا تغییر هر بخش، دکمه آن را بزنید.`,
      keyboard,
    ];
  }

  async function ask(ctx, step, question, back, clear) {
    setPendingStep(db, ctx.from.id, step);
    const keyboard = new InlineKeyboard();
    if (clear) keyboard.text('پاک کردن این بخش', clear).danger();
    await edit(ctx, question, keyboard.text('انصراف', back));
  }

  // Handles apps:<action>:<id>[:<value>] after checking that the app still exists.
  function on(action, handler) {
    staff.callbackQuery(new RegExp(`^apps:${action}:(\\d+)(?::(\\w+))?$`), async (ctx) => {
      const app = getApp(db, Number(ctx.match[1]));
      if (!app) return alert(ctx, GONE);
      await handler(ctx, app, ctx.match[2]);
    });
  }

  staff.callbackQuery('apps:devices', (ctx) => edit(ctx, ...devicesScreen()));
  staff.callbackQuery(/^apps:device:(android|ios|windows)$/, (ctx) => edit(ctx, ...deviceScreen(ctx.match[1])));
  staff.callbackQuery(/^apps:add:(android|ios|windows)$/, (ctx) =>
    ask(ctx, `app_add:${ctx.match[1]}`, 'نام برنامه را بفرستید.', `apps:device:${ctx.match[1]}`),
  );

  on('app', (ctx, { id }) => edit(ctx, ...appScreen(id)));
  on('rename', (ctx, { id, name }) =>
    ask(ctx, `app_rename:${id}`, `نام جدید برنامه «${name}» را بفرستید.`, `apps:app:${id}`),
  );
  on('part', async (ctx, app, part) => {
    if (!Object.hasOwn(PARTS, part)) return alert(ctx, GONE);
    let what = 'متن این بخش را در یک پیام بفرستید.';
    if (part === 'download_url') what = 'لینک دانلود را بفرستید.';
    if (part === 'video') what = 'ویدیو را بفرستید (به صورت ویدیو، نه فایل).';
    await ask(
      ctx,
      `app_part:${app.id}:${part}`,
      `${PARTS[part]} برای «${app.name}»\n\n${what}`,
      `apps:app:${app.id}`,
      app[part] && `apps:clear:${app.id}:${part}`,
    );
  });
  on('clear', async (ctx, { id }, part) => {
    if (!Object.hasOwn(PARTS, part)) return alert(ctx, GONE);
    setAppPart(db, id, part, null);
    await edit(ctx, ...appScreen(id, 'پاک شد.\n\n'));
  });
  on('visible', async (ctx, { id }, value) => {
    if (!setAppVisible(db, id, value === '1' ? 1 : 0)) return alert(ctx, 'اول حداقل یک بخش را پر کنید.');
    await edit(ctx, ...appScreen(id));
  });
  on('move', (ctx, app, direction) => {
    moveApp(db, app, direction);
    return edit(ctx, ...appScreen(app.id));
  });
  on('preview', async (ctx, app) => {
    await answer(ctx);
    await sendTutorial(ctx.api, ctx.chat.id, app);
  });
  on('delete', async (ctx, app, confirmed) => {
    if (confirmed !== 'yes') {
      const keyboard = new InlineKeyboard()
        .text('حذف شود', `apps:delete:${app.id}:yes`)
        .danger()
        .text('انصراف', `apps:app:${app.id}`);
      return edit(ctx, `برنامه «${app.name}» و همه آموزش آن برای همیشه حذف شود؟`, keyboard);
    }
    deleteApp(db, app.id);
    await edit(ctx, ...deviceScreen(app.device, `برنامه «${app.name}» حذف شد.\n\n`));
  });

  // Returns the value to save for a part, or undefined if the message does not fit it.
  function readPart(part, { text, entities, video }) {
    if (part === 'video') return video?.file_id;
    if (!text || text.startsWith('/') || text.length > MAX_PART) return undefined;
    if (part === 'download_url') return isUrl(text.trim()) ? text.trim() : undefined;
    return JSON.stringify({ text, entities });
  }

  staff.on('message').filter((ctx) => STEP.test(ctx.user.pending_step ?? ''), async (ctx) => {
    const [, action, target, part] = ctx.user.pending_step.match(STEP);
    const app = action === 'add' ? undefined : getApp(db, Number(target));
    if (action !== 'add' && !app) return ctx.reply(GONE);

    const retry = (text) => {
      setPendingStep(db, ctx.from.id, ctx.user.pending_step);
      const back = app ? `apps:app:${app.id}` : `apps:device:${target}`;
      return send(ctx, text, new InlineKeyboard().text('انصراف', back));
    };

    if (action === 'part') {
      const value = readPart(part, ctx.message);
      if (!value) {
        if (part === 'video') return retry('این پیام ویدیو نیست. یک ویدیو بفرستید.');
        if (part === 'download_url') return retry('لینک درست نیست. باید با http یا https شروع شود.');
        return retry(`فقط متن تا ${MAX_PART} حرف قابل قبول است. دوباره بفرستید.`);
      }
      setAppPart(db, app.id, part, value);
      return send(ctx, ...appScreen(app.id, `${PARTS[part]} ذخیره شد.\n\n`));
    }

    const name = parseName(ctx.message.text ?? '');
    if (!name || name.startsWith('/')) return retry(BAD_NAME);
    if (action === 'rename') {
      if (!renameApp(db, app.id, name)) return retry(NAME_TAKEN);
      return send(ctx, ...appScreen(app.id, 'نام تغییر کرد.\n\n'));
    }
    const added = addApp(db, target, name);
    if (!added) return retry(NAME_TAKEN);
    await send(ctx, ...appScreen(added.id, 'برنامه اضافه شد و فعلا مخفی است.\n\n'));
  });

  return apps;
}
