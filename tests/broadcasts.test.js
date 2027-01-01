import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBroadcasts } from '../src/services/broadcasts.js';
import { CUSTOMER, glassButtons, OWNER, setup } from './helpers.js';

const USERS = [OWNER, CUSTOMER, 20, 21];

// Four users, and a draft the owner has just written.
async function openDraft(content = { text: 'خبر مهم' }) {
  const bot = setup();
  const { api, capture, command, db, message, press } = bot;
  for (const id of USERS) await command(id, '/start');
  await press(OWNER, 'broadcast:new');
  const preview = await message(OWNER, content);
  return {
    ...bot,
    preview,
    broadcast: (id = 1) => db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(id),
    async sendAll(id = 1) {
      const confirmed = await press(OWNER, `broadcast:send:${id}`);
      const rest = await capture(() => runBroadcasts(db, api));
      return [...confirmed, ...rest];
    },
    resume: () => capture(() => runBroadcasts(db, api)),
  };
}
// Everyone who got a copy, in order. Calls are counted per user because sending overlaps the confirmation.
const receivers = (calls) => calls.filter((call) => call.method === 'copyMessage').map((call) => call.chat_id);

// Makes Telegram answer with an error for the first copy to one user.
function failOnce(api, userId, error) {
  let failed = false;
  api.config.use((prev, method, payload, signal) => {
    if (method !== 'copyMessage' || payload.chat_id !== userId || failed) return prev(method, payload, signal);
    failed = true;
    if (error instanceof Error) throw error;
    return { ok: false, ...error };
  });
}

test('a broadcast is previewed first and nobody gets it before confirmation', async () => {
  const { broadcast, preview, resume } = await openDraft();
  assert.deepEqual(receivers(preview), [OWNER]);
  assert.match(preview.at(-1).text, /برای 4 نفر/);
  assert.deepEqual(await resume(), []);
  assert.equal(broadcast().status, 'DRAFT');
});

test('everyone except banned users gets it once, and the author gets a report', async () => {
  const { blocked, broadcast, db, press, sendAll } = await openDraft();
  db.exec('UPDATE users SET banned = 1 WHERE telegram_id = 20');
  blocked.add(21);
  const calls = await sendAll();
  assert.deepEqual([...new Set(receivers(calls))], [OWNER, CUSTOMER]);
  const report = calls.at(-1);
  assert.equal(report.chat_id, OWNER);
  assert.match(report.text, /کل گیرنده‌ها: 3\nارسال شد: 2\nربات را بسته‌اند: 1\nناموفق: 0/);
  assert.equal(broadcast().status, 'DONE');
  assert.match((await press(OWNER, 'broadcast:send:1'))[0].text, /قبلا ارسال یا لغو/);
});

test('buttons are checked, previewed and sent', async () => {
  const { message, press, sendAll } = await openDraft({ photo: [{ file_id: 'p' }], caption: 'خبر' });
  await press(OWNER, 'broadcast:buttons:1');
  assert.match((await message(OWNER, { text: 'کانال ما' }))[0].text, /درست نیستند/);
  const preview = await message(OWNER, { text: 'کانال ما - https://t.me/example\nسایت-https://x.example/a-b' });
  const expected = [
    [{ text: 'کانال ما', url: 'https://t.me/example' }],
    [{ text: 'سایت', url: 'https://x.example/a-b' }],
  ];
  assert.deepEqual(preview[0].reply_markup.inline_keyboard, expected);
  const copy = (await sendAll()).find((call) => call.method === 'copyMessage' && call.chat_id === CUSTOMER);
  assert.deepEqual(copy.reply_markup.inline_keyboard, expected);
});

test('a cancelled draft goes to nobody', async () => {
  const { broadcast, preview, press, resume } = await openDraft();
  await press(OWNER, glassButtons(preview).find((button) => button.text === 'انصراف').callback_data);
  await press(OWNER, 'broadcast:send:1');
  assert.deepEqual(await resume(), []);
  assert.equal(broadcast().status, 'CANCELLED');
});

test('after a network failure it continues with the same user and skips nobody', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { api, broadcast, resume, sendAll } = await openDraft();
  failOnce(api, 20, new Error('network down'));
  await sendAll();
  assert.deepEqual([broadcast().status, broadcast().sent, broadcast().last_user_id], ['SENDING', 2, CUSTOMER]);
  assert.deepEqual(receivers(await resume()), [20, 21]);
  assert.deepEqual([broadcast().status, broadcast().sent], ['DONE', 4]);
});

test('a flood limit is waited out and the user still gets the message', async (t) => {
  // The wait does not keep the process alive on its own, so the test has to.
  const alive = setInterval(() => {}, 10);
  t.after(() => clearInterval(alive));
  const { api, broadcast, sendAll } = await openDraft();
  failOnce(api, CUSTOMER, { error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0.05 } });
  const calls = await sendAll();
  assert.ok(receivers(calls).includes(CUSTOMER));
  assert.deepEqual([broadcast().status, broadcast().sent, broadcast().failed], ['DONE', 4, 0]);
});

test('stopping in the middle keeps the rest from being sent', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { api, broadcast, press, resume, sendAll } = await openDraft();
  failOnce(api, 20, new Error('network down'));
  await sendAll();
  await press(OWNER, 'broadcast:cancel:1');
  assert.deepEqual(await resume(), []);
  assert.deepEqual([broadcast().status, broadcast().sent], ['CANCELLED', 2]);
});

test('deleting the original message ends the broadcast and tells the author', async () => {
  const { api, broadcast, sendAll } = await openDraft();
  failOnce(api, CUSTOMER, { error_code: 400, description: 'Bad Request: message to copy not found' });
  assert.match((await sendAll()).at(-1).text, /پیام اصلی از این گفتگو پاک شده/);
  assert.equal(broadcast().status, 'FAILED');
});

test('people who join after the start are not part of it', async () => {
  const { broadcast, command, db, sendAll } = await openDraft();
  await command(30, '/start');
  db.exec("UPDATE users SET joined_at = '2999-01-01T00:00:00.000Z' WHERE telegram_id = 30");
  assert.ok(!receivers(await sendAll()).includes(30));
  assert.equal(broadcast().sent, 4);
});

test('albums and commands are refused, and customers cannot broadcast', async () => {
  const { broadcast, message, press } = await openDraft();
  await press(OWNER, 'broadcast:new');
  assert.match((await message(OWNER, { photo: [{ file_id: 'p' }], media_group_id: '1' }))[0].text, /آلبوم/);
  assert.match((await message(OWNER, { text: '/unknown' }))[0].text, /نمی‌تواند با/);
  for (const data of ['broadcast:new', 'broadcast:send:1', 'broadcast:cancel:1']) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  assert.equal(broadcast().status, 'DRAFT');
  assert.equal(broadcast(2), undefined);
});
