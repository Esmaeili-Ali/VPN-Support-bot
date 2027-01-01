import { createBot } from '../src/bot/bot.js';
import { openDatabase } from '../src/db/database.js';
import { makeOwner } from '../src/repositories/users.js';

export const OWNER = 1;
export const CUSTOMER = 2;
export const LEVELS = [
  { invites: 1, discount: 10 },
  { invites: 2, discount: 20 },
  { invites: 4, discount: 30 },
];

// A bot with a fake Telegram: every helper sends one update and returns the API calls it caused.
export function setup() {
  const db = openDatabase(':memory:');
  makeOwner(db, OWNER);
  const bot = createBot('123456:TEST-token', db, LEVELS);
  bot.botInfo = { id: 99, is_bot: true, first_name: 'Test', username: 'test_bot' };
  const calls = [];
  const blocked = new Set(); // chats that Telegram refuses to send to
  let sentId = 1000;
  bot.api.config.use(async (_prev, method, payload) => {
    if (blocked.has(payload.chat_id)) return { ok: false, error_code: 403, description: 'Forbidden: bot was blocked' };
    const { document, ...rest } = payload; // a file cannot be turned into JSON
    calls.push({ method, ...JSON.parse(JSON.stringify(rest)), ...(document && { document }) });
    return { ok: true, result: { message_id: ++sentId } };
  });

  let id = 0;
  async function capture(work) {
    calls.length = 0;
    await work();
    return [...calls];
  }
  const send = (update) => capture(() => bot.handleUpdate({ update_id: ++id, ...update }));
  const person = (userId) => ({ id: userId, is_bot: false, first_name: `User ${userId}` });
  const message = (userId, content, type = 'private') =>
    send({
      message: {
        message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: userId, type }, from: person(userId), ...content,
      },
    });
  const command = (userId, text) =>
    message(userId, { text, entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] });
  const press = (userId, data) =>
    send({
      callback_query: {
        id: '1', chat_instance: '1', data, from: person(userId),
        message: { message_id: 1, date: 0, chat: { id: userId, type: 'private' } },
      },
    });
  return { api: bot.api, blocked, capture, db, message, command, press };
}

export const labels = (keyboard) => keyboard.flat().map((button) => button.text);
export const glassButtons = (calls) => calls.at(-1).reply_markup.inline_keyboard.flat();
