import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Api } from 'grammy';
import { createFloodGuard } from '../src/bot/flood.js';
import { addUrls } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { findUser } from '../src/repositories/users.js';
import { CUSTOMER, OWNER, setup } from './helpers.js';

const START = Date.parse('2027-01-01T15:00:00Z');
const MINUTE = 60_000;
const to = (calls, chatId) => calls.filter((call) => call.chat_id === chatId);

function open(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const bot = setup();
  const { command, db, press } = bot;
  let now = START;
  const wait = (time) => t.mock.timers.setTime((now += time));
  wait(2 * MINUTE); // past the quiet time after a start
  return {
    ...bot,
    wait,
    user: (id = CUSTOMER) => findUser(db, id),
    // Returns the calls of the last one.
    async presses(count, id = CUSTOMER) {
      let calls;
      for (let i = 0; i < count; i++) calls = await press(id, 'menu:invite');
      return calls;
    },
    async messages(count, id = CUSTOMER) {
      let calls;
      for (let i = 0; i < count; i++) calls = await command(id, '/help');
      return calls;
    },
  };
}

test('the 11th action in 10 seconds gives one warning and a minute of silence', async (t) => {
  const { messages, presses, user, wait } = open(t);
  assert.ok((await presses(5)).length);
  assert.match((await messages(5))[0].text, /دستورها/);
  const [warning] = await messages(1);
  assert.match(warning.text, /اخطار 1 از 3/);
  assert.deepEqual(await messages(30), []);
  assert.deepEqual(await presses(1), []);
  wait(MINUTE - 1);
  assert.deepEqual(await messages(1), []);
  wait(1);
  assert.match((await messages(1))[0].text, /دستورها/);
  assert.equal(user().flood_warnings, 1);
});

test('ten actions every ten seconds is allowed', async (t) => {
  const { messages, user, wait } = open(t);
  for (let round = 0; round < 5; round++) {
    await messages(10);
    wait(10_000);
  }
  assert.equal(user().flood_warnings, 0);
});

test('the third warning bans, tells staff, and unbanning starts again from zero', async (t) => {
  const { db, messages, press, user, wait } = open(t);
  for (const number of [1, 2]) {
    assert.match((await messages(11))[0].text, new RegExp(`اخطار ${number} از 3`));
    wait(MINUTE);
  }
  const calls = await messages(11);
  assert.match(to(calls, CUSTOMER)[0].text, /مسدود شدید/);
  assert.match(to(calls, OWNER)[0].text, /مسدود شد/);
  assert.equal(user().banned, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'auto_banned'").get().n, 1);

  await press(OWNER, `customer:ban:${CUSTOMER}:0`);
  assert.deepEqual([user().banned, user().flood_warnings], [0, 0]);
});

test('a banned user who keeps writing is soon ignored', async (t) => {
  const { db, messages, user } = open(t);
  await messages(1);
  db.exec(`UPDATE users SET banned = 1 WHERE telegram_id = ${CUSTOMER}`);
  assert.match((await messages(9))[0].text, /مسدود شده‌اید/);
  assert.deepEqual(await messages(5), []);
  assert.equal(user().flood_warnings, 0);
});

test('owners and admins are not limited', async (t) => {
  const { db, messages } = open(t);
  await messages(1, 3);
  db.exec("UPDATE users SET role = 'admin' WHERE telegram_id = 3");
  for (const id of [OWNER, 3]) assert.match((await messages(40, id))[0].text, /دستورها/);
});

test('a receipt is accepted even while the customer is being ignored', async (t) => {
  const { db, message, messages, press } = open(t);
  addUrls(db, 1, ['https://x.example/1']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  await press(CUSTOMER, 'plan:1');
  await messages(20);
  const calls = await message(CUSTOMER, { photo: [{ file_id: 'receipt' }] });
  assert.ok(calls.some((call) => call.method === 'sendPhoto'));
  assert.deepEqual(await message(CUSTOMER, { photo: [{ file_id: 'again' }] }), []);
});

test('an album counts as one message', async (t) => {
  const { message, user } = open(t);
  for (let i = 0; i < 10; i++) await message(CUSTOMER, { photo: [{ file_id: 'p' }], media_group_id: 'a' });
  for (let i = 0; i < 9; i++) await message(CUSTOMER, { text: 'x' });
  assert.equal(user().flood_warnings, 0);
});

test('messages that arrive together after the bot was off are not spam', async (t) => {
  const { message, user } = open(t);
  // Messages carry their own time, so a day of messages arriving together is fine.
  for (let i = 20; i > 0; i--) await message(CUSTOMER, { text: 'x', date: START / 1000 - i * 60 });
  assert.equal(user().flood_warnings, 0);
});

test('button presses are not counted for a minute after a start or a lost connection', async (t) => {
  const { db, wait } = open(t);
  const api = new Api('123456:TEST-token');
  api.config.use(async () => {
    throw new Error('network down');
  });
  const check = createFloodGuard(db, api);
  const presses = (count) => {
    let result;
    for (let i = 0; i < count; i++) result = check({ from: { id: CUSTOMER }, user: { role: 'customer' }, callbackQuery: {} });
    return result;
  };
  db.exec(`INSERT INTO users (telegram_id) VALUES (${CUSTOMER})`);

  assert.equal(presses(30), 'ok');
  wait(MINUTE);
  await assert.rejects(api.getUpdates());
  assert.equal(presses(30), 'ok');
  wait(MINUTE);
  assert.equal(presses(10), 'ok');
  assert.equal(presses(1), 'warn');
});
