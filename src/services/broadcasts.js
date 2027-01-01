import { setTimeout as sleep } from 'node:timers/promises';
import { GrammyError, InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import {
  finishBroadcast,
  getBroadcast,
  getNextRecipient,
  getSendingBroadcast,
  recordRecipient,
} from '../repositories/broadcasts.js';

const PAUSE = 40; // about 25 messages a second, Telegram allows 30

let running = null;
let stopping = false;

export const copyBroadcast = (api, chatId, { author_id: authorId, message_id: messageId, buttons }) =>
  api.copyMessage(chatId, authorId, messageId, {
    reply_markup: InlineKeyboard.from(JSON.parse(buttons).map(({ text, url }) => [InlineKeyboard.url(text, url)])),
  });

export const reportText = ({ id, total, sent, blocked, failed }) =>
  `پیام همگانی شماره ${id}\n\nکل گیرنده‌ها: ${total}\nارسال شد: ${sent}\nربات را بسته‌اند: ${blocked}\nناموفق: ${failed}`;

async function finish(db, api, id, status, title) {
  if (!finishBroadcast(db, id, status)) return;
  const broadcast = getBroadcast(db, id);
  await api
    .sendMessage(broadcast.author_id, `${title}\n\n${reportText(broadcast)}`)
    .catch((error) => logError(error, { job: 'broadcast-report', broadcast: id }));
}

// Sends to one user. Returns false when the whole run has to stop for now and continue later.
async function sendToNext(db, api, broadcast) {
  const userId = getNextRecipient(db, broadcast);
  if (!userId) {
    await finish(db, api, broadcast.id, 'DONE', '✅ ارسال پیام همگانی تمام شد.');
    return true;
  }
  try {
    await copyBroadcast(api, userId, broadcast);
    recordRecipient(db, broadcast.id, userId, 'sent');
  } catch (error) {
    if (error instanceof GrammyError && error.error_code === 429) {
      // ref: false lets the bot shut down during a long wait.
      await sleep((error.parameters.retry_after ?? 5) * 1000, undefined, { ref: false });
      return true;
    }
    if (!(error instanceof GrammyError) || error.error_code >= 500) {
      logError(error, { job: 'broadcast', broadcast: broadcast.id });
      return false;
    }
    if (error.description.includes('message to copy not found')) {
      await finish(db, api, broadcast.id, 'FAILED', '❌ ارسال متوقف شد، چون پیام اصلی از این گفتگو پاک شده است.');
      return true;
    }
    recordRecipient(db, broadcast.id, userId, error.error_code === 403 ? 'blocked' : 'failed');
  }
  await sleep(PAUSE);
  return true;
}

async function run(db, api) {
  let broadcast;
  // Read again for every user, so pressing stop works right away.
  while (!stopping && (broadcast = getSendingBroadcast(db))) {
    if (!(await sendToNext(db, api, broadcast))) return;
  }
}

// Only one run at a time. Calling it again returns the run that is already going.
// The position is saved after each send, so a crash can repeat one user but never skips anyone.
export function runBroadcasts(db, api) {
  running ??= run(db, api).finally(() => {
    running = null;
  });
  return running;
}

// Lets the current message finish. The rest continues at the next start.
export function pauseBroadcasts() {
  stopping = true;
}
