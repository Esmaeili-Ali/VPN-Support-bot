import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CUSTOMER, labels, OWNER, setup } from './helpers.js';

const CUSTOMER_LABELS = ['خرید سرویس', 'آموزش اتصال', 'پشتیبانی', 'حساب کاربری', 'دعوت از دوستان'];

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

test('the owner changes the welcome text and customers see it with its formatting', async () => {
  const { command, message, press } = setup();
  const [bottom, glass] = await command(OWNER, '/start');
  assert.ok(labels(bottom.reply_markup.keyboard).includes('پنل مدیریت'));
  assert.ok(labels(glass.reply_markup.inline_keyboard).includes('پنل مدیریت'));

  await press(OWNER, 'admin:welcome');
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

  await press(OWNER, 'admin:welcome');
  assert.equal((await command(OWNER, '/cancel'))[0].text, 'لغو شد.');
  await message(OWNER, { text: 'بعد از لغو' });

  await press(OWNER, 'admin:welcome');
  await press(OWNER, 'menu:buy');
  await message(OWNER, { text: 'بعد از دکمه' });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, original);

  await press(OWNER, 'admin:welcome');
  await message(OWNER, { photo: [] });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, original);
  await message(OWNER, { text: 'متن بعد از عکس' });
  assert.equal((await command(CUSTOMER, '/start'))[1].text, 'متن بعد از عکس');
});

test('a customer cannot change the welcome text', async () => {
  const { db, message, press } = setup();
  await press(CUSTOMER, 'admin:welcome');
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

test('emojis and stickers get a wave, other messages do not', async () => {
  const { message, press } = setup();
  for (const content of [{ text: '👋' }, { text: '❤' }, { text: '👍🏽 😂' }, { text: '🇮🇷' }, { sticker: { file_id: 's' } }, { dice: { emoji: '🎲', value: 1 } }]) {
    assert.deepEqual((await message(CUSTOMER, content)).map((call) => call.text), ['👋']);
  }
  for (const text of ['123', 'سلام 👋', '#']) assert.deepEqual(await message(OWNER, { text }), []);

  // In an open support conversation they go to staff.
  await press(CUSTOMER, 'menu:support');
  const calls = await message(CUSTOMER, { sticker: { file_id: 's' } });
  assert.ok(calls.some((call) => call.method === 'forwardMessage'));
  assert.ok(calls.every((call) => call.text !== '👋'));
});
