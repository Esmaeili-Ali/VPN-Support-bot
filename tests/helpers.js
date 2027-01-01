import { createBot } from '../src/bot/bot.js';
import { openDatabase } from '../src/db/database.js';
import { makeOwner } from '../src/repositories/users.js';

export const OWNER = 1;
export const CUSTOMER = 2;

// A bot with a fake Telegram: every helper sends one update and returns the API calls it caused.
export function setup() {
  const db = openDatabase(':memory:');
  makeOwner(db, OWNER);
  const bot = createBot('123456:TEST-token', db);
  bot.botInfo = { id: 99, is_bot: true, first_name: 'Test', username: 'test_bot' };
  const calls = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, ...JSON.parse(JSON.stringify(payload)) });
    return { ok: true, result: true };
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
    send({ message: { message_id: id, date: 0, chat: { id: userId, type }, from: person(userId), ...content } });
  const command = (userId, text) =>
    message(userId, { text, entities: [{ type: 'bot_command', offset: 0, length: text.length }] });
  const press = (userId, data) =>
    send({
      callback_query: {
        id: '1', chat_instance: '1', data, from: person(userId),
        message: { message_id: 1, date: 0, chat: { id: userId, type: 'private' } },
      },
    });
  return { api: bot.api, capture, db, message, command, press };
}

export const labels = (keyboard) => keyboard.flat().map((button) => button.text);
export const glassButtons = (calls) => calls.at(-1).reply_markup.inline_keyboard.flat();
