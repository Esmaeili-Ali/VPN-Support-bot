import { Composer, GrammyError, InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { audit } from '../repositories/audit.js';
import {
  addDraft,
  countAudience,
  finishBroadcast,
  getBroadcast,
  setButtons,
  startBroadcast,
} from '../repositories/broadcasts.js';
import { setPendingStep } from '../repositories/users.js';
import { copyBroadcast, reportText, runBroadcasts } from '../services/broadcasts.js';
import { alert, edit, isUrl, send } from '../utils/telegram.js';

const MAX_BUTTONS = 10;
const ENDED = 'این پیام همگانی قبلا ارسال یا لغو شده است.';
const ASK_BUTTONS =
  'هر دکمه را در یک خط بفرستید، اول نام و بعد لینک. مثال:\n\nکانال ما - https://t.me/example\n\n' +
  `حداکثر ${MAX_BUTTONS} دکمه. دکمه‌های قبلی این پیام جایگزین می‌شوند.`;

// Returns [{ text, url }], or null if any line is wrong.
function parseButtons(text = '') {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const buttons = lines.map((line) => {
    const [, label, url] = line.match(/^(.{1,64}?)\s*-\s*(https?:\/\/\S+)$/i) ?? [];
    return label && isUrl(url) ? { text: label, url } : null;
  });
  return buttons.length && buttons.length <= MAX_BUTTONS && buttons.every(Boolean) ? buttons : null;
}

export function createBroadcasts(db) {
  const broadcasts = new Composer();
  const staff = broadcasts.filter((ctx) => ctx.user.role !== 'customer');

  // Shows the message exactly as users will get it, then asks for confirmation.
  async function preview(ctx, broadcast) {
    await copyBroadcast(ctx.api, ctx.chat.id, broadcast);
    const hasButtons = broadcast.buttons !== '[]';
    await send(
      ctx,
      `پیام بالا برای ${countAudience(db)} نفر فرستاده می‌شود. تا پایان ارسال، پیام اصلی خود را پاک نکنید.`,
      new InlineKeyboard()
        .text('ارسال به همه', `broadcast:send:${broadcast.id}`)
        .success()
        .row()
        .text(hasButtons ? 'تغییر دکمه‌ها' : 'افزودن دکمه', `broadcast:buttons:${broadcast.id}`)
        .text('انصراف', `broadcast:cancel:${broadcast.id}`)
        .danger(),
    );
  }

  function on(action, handler) {
    staff.callbackQuery(new RegExp(`^broadcast:${action}:(\\d+)$`), async (ctx) => {
      const broadcast = getBroadcast(db, Number(ctx.match[1]));
      if (!broadcast) return alert(ctx, ENDED);
      await handler(ctx, broadcast);
    });
  }

  const progressKeyboard = (id) =>
    new InlineKeyboard().text('به‌روزرسانی', `broadcast:status:${id}`).text('توقف ارسال', `broadcast:cancel:${id}`).danger();

  staff.callbackQuery('broadcast:new', async (ctx) => {
    setPendingStep(db, ctx.from.id, 'broadcast');
    await edit(
      ctx,
      'پیام همگانی را بفرستید: متن، عکس، ویدیو یا فایل.\nقبل از ارسال، پیش‌نمایش آن را می‌بینید.',
      new InlineKeyboard().text('انصراف', 'admin:panel'),
    );
  });

  on('buttons', async (ctx, { id, status }) => {
    if (status !== 'DRAFT') return alert(ctx, ENDED);
    setPendingStep(db, ctx.from.id, `broadcast_buttons:${id}`);
    await send(ctx, ASK_BUTTONS);
  });

  on('send', async (ctx, { id }) => {
    if (!startBroadcast(db, id)) return alert(ctx, ENDED);
    audit(db, ctx.from.id, 'broadcast_started', `broadcast:${id}`, null, null);
    await edit(ctx, `در حال ارسال...\n\n${reportText(getBroadcast(db, id))}`, progressKeyboard(id));
    // Not awaited: sending takes minutes and the bot has to keep answering.
    runBroadcasts(db, ctx.api).catch((error) => logError(error, { job: 'broadcast', broadcast: id }));
  });

  on('status', async (ctx, broadcast) => {
    const sending = broadcast.status === 'SENDING';
    await edit(
      ctx,
      `${sending ? 'در حال ارسال...' : 'ارسال تمام شده است.'}\n\n${reportText(broadcast)}`,
      sending ? progressKeyboard(broadcast.id) : undefined,
    );
  });

  on('cancel', async (ctx, { id, status }) => {
    if (!finishBroadcast(db, id, 'CANCELLED')) return alert(ctx, ENDED);
    audit(db, ctx.from.id, 'broadcast_cancelled', `broadcast:${id}`, status, 'CANCELLED');
    await edit(
      ctx,
      status === 'DRAFT' ? 'پیام همگانی لغو شد و برای کسی نرفت.' : `ارسال متوقف شد.\n\n${reportText(getBroadcast(db, id))}`,
    );
  });

  staff.on('message').filter((ctx) => ctx.user.pending_step === 'broadcast', async (ctx) => {
    const { message_id: messageId, media_group_id: album, text } = ctx.message;
    const retry = (reason) => {
      setPendingStep(db, ctx.from.id, 'broadcast');
      return ctx.reply(reason);
    };
    if (album) return retry('آلبوم پشتیبانی نمی‌شود. یک عکس یا ویدیو بفرستید.');
    if (text?.startsWith('/')) return retry('پیام همگانی نمی‌تواند با / شروع شود. دوباره بفرستید یا /cancel را بزنید.');

    const draft = addDraft(db, ctx.from.id, messageId);
    try {
      await preview(ctx, draft);
    } catch (error) {
      if (!(error instanceof GrammyError)) throw error;
      finishBroadcast(db, draft.id, 'CANCELLED');
      await retry('این نوع پیام را نمی‌توان برای همه فرستاد. متن، عکس، ویدیو یا فایل بفرستید.');
    }
  });

  staff.on('message').filter((ctx) => ctx.user.pending_step?.startsWith('broadcast_buttons:'), async (ctx) => {
    const draft = getBroadcast(db, Number(ctx.user.pending_step.split(':')[1]));
    if (draft?.status !== 'DRAFT') return ctx.reply(ENDED);
    const retry = (reason) => {
      setPendingStep(db, ctx.from.id, ctx.user.pending_step);
      return ctx.reply(reason);
    };
    const buttons = parseButtons(ctx.message.text);
    if (!buttons) return retry(`دکمه‌ها درست نیستند.\n\n${ASK_BUTTONS}`);

    setButtons(db, draft.id, buttons);
    try {
      await preview(ctx, getBroadcast(db, draft.id));
    } catch (error) {
      if (!(error instanceof GrammyError)) throw error;
      setButtons(db, draft.id, JSON.parse(draft.buttons));
      await retry(`تلگرام یکی از لینک‌ها را قبول نکرد.\n\n${ASK_BUTTONS}`);
    }
  });

  return broadcasts;
}
