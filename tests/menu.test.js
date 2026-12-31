import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBot } from '../src/bot/bot.js';
import { openDatabase } from '../src/db/database.js';
import { makeOwner } from '../src/repositories/users.js';

const OWNER = 1;
const CUSTOMER = 2;
const EDIT_WELCOME = 'تغییر متن خوش آمدگویی';
const CUSTOMER_LABELS = ['خرید سرویس', 'آموزش اتصال', 'پشتیبانی', 'حساب کاربری', 'دعوت از دوستان'];
const SOON = 'این بخش به‌زودی فعال می‌شود.';

function setup() {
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
  // Sends one update and returns the API calls it caused.
  async function send(update) {
    calls.length = 0;
    await bot.handleUpdate({ update_id: ++id, ...update });
    return [...calls];
  }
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
  return { db, message, command, press };
}

const labels = (keyboard) => keyboard.flat().map((button) => button.text);

test('/start registers the customer once and shows both menus', async () => {
  const { db, command } = setup();
  await command(CUSTOMER, '/start');
  const [bottom, welcome] = await command(CUSTOMER, '/start');

  assert.deepEqual(labels(bottom.reply_markup.keyboard), CUSTOMER_LABELS);
  assert.deepEqual(labels(welcome.reply_markup.inline_keyboard), CUSTOMER_LABELS);
  assert.match(welcome.text, /به لوتوس وی‌پی‌ان خوش آمدید/);
  const rows = db.prepare('SELECT role, first_name FROM users WHERE telegram_id = ?').all(CUSTOMER);
  assert.deepEqual(rows.map((row) => ({ ...row })), [{ role: 'customer', first_name: 'User 2' }]);
});

test('only the buy glass button is blue', async () => {
  const { command } = setup();
  const [, welcome] = await command(CUSTOMER, '/start');
  const styled = welcome.reply_markup.inline_keyboard.flat().filter((button) => button.style);
  assert.deepEqual(styled, [{ text: 'خرید سرویس', style: 'primary', callback_data: 'menu:buy' }]);
});

test('unfinished sections answer from both menus', async () => {
  const { message, press } = setup();
  for (const text of CUSTOMER_LABELS) {
    assert.equal((await message(CUSTOMER, { text }))[0].text, SOON);
  }
  for (const id of ['buy', 'tutorial', 'support', 'account', 'invite']) {
    const [answer] = await press(CUSTOMER, `menu:${id}`);
    assert.equal(answer.method, 'answerCallbackQuery');
    assert.equal(answer.text, SOON);
  }
});

test('the owner changes the welcome text and customers see it with its formatting', async () => {
  const { command, message, press } = setup();
  const [bottom, glass] = await command(OWNER, '/start');
  assert.ok(labels(bottom.reply_markup.keyboard).includes(EDIT_WELCOME));
  assert.ok(labels(glass.reply_markup.inline_keyboard).includes(EDIT_WELCOME));

  await press(OWNER, 'menu:edit_welcome');
  const entities = [{ type: 'bold', offset: 0, length: 4 }];
  await message(OWNER, { text: 'سلام دوست من', entities });

  const [, welcome] = await command(CUSTOMER, '/start');
  assert.equal(welcome.text, 'سلام دوست من');
  assert.deepEqual(welcome.entities, entities);

  await message(OWNER, { text: 'یک پیام معمولی' });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, 'سلام دوست من');
});

test('cancel, a menu button or a photo never becomes the welcome text', async () => {
  const { command, message, press } = setup();
  const original = (await command(CUSTOMER, '/start'))[1].text;

  await message(OWNER, { text: EDIT_WELCOME });
  assert.equal((await command(OWNER, '/cancel'))[0].text, 'لغو شد.');
  await message(OWNER, { text: 'بعد از لغو' });

  await message(OWNER, { text: EDIT_WELCOME });
  await press(OWNER, 'menu:buy');
  await message(OWNER, { text: 'بعد از دکمه' });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, original);

  await message(OWNER, { text: EDIT_WELCOME });
  await message(OWNER, { photo: [] });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, original);
  await message(OWNER, { text: 'متن بعد از عکس' });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, 'متن بعد از عکس');
});

test('a customer cannot change the welcome text', async () => {
  const { db, message, press } = setup();
  await press(CUSTOMER, 'menu:edit_welcome');
  await message(CUSTOMER, { text: EDIT_WELCOME });
  await message(CUSTOMER, { text: 'هک شد' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM settings').get().n, 0);
});

test('a banned user only sees the ban message', async () => {
  const { db, command, press } = setup();
  await command(CUSTOMER, '/start');
  db.prepare('UPDATE users SET banned = 1 WHERE telegram_id = ?').run(CUSTOMER);

  for (const calls of [await command(CUSTOMER, '/start'), await press(CUSTOMER, 'menu:buy')]) {
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /مسدود شده‌اید/);
  }
});

test('messages in groups are ignored', async () => {
  const { message } = setup();
  assert.deepEqual(await message(CUSTOMER, { text: 'خرید سرویس' }, 'group'), []);
});
