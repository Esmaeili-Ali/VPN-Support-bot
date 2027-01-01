import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { releaseIdle, remindStaff } from '../src/services/support.js';
import { CUSTOMER, glassButtons, OWNER, setup } from './helpers.js';

const ADMIN = 3;
const START = Date.parse('2027-01-01T15:00:00Z');
const MINUTE = 60_000;
const to = (calls, chatId) => calls.filter((call) => call.chat_id === chatId);
const labelsOf = (call) => call.reply_markup.inline_keyboard.flat().map((button) => button.text);

// A customer with an open ticket, two staff members, and a clock that only moves when told to.
async function openDesk(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const bot = setup();
  const { api, capture, db, message, press } = bot;
  await message(ADMIN, { text: 'hi' });
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${ADMIN}`);
  await press(CUSTOMER, 'menu:support');
  return {
    ...bot,
    ticket: (id = 1) => db.prepare('SELECT * FROM tickets WHERE id = ?').get(id),
    history: () =>
      db.prepare('SELECT from_staff, sender_id, kind, text FROM ticket_messages ORDER BY id').all().map((row) => ({ ...row })),
    // The message in a staff chat that belongs to the ticket, to reply to.
    copyIn: (chatId) =>
      db.prepare('SELECT max(message_id) AS id FROM ticket_copies WHERE chat_id = ? AND is_card = 0').get(chatId).id,
    reply(staffId, text) {
      return message(staffId, { text, reply_to_message: { message_id: this.copyIn(staffId) } });
    },
    setMinutes: (minutes) => t.mock.timers.setTime(START + minutes * MINUTE),
    release: () => capture(() => releaseIdle(db, api)),
    remind: () => capture(() => remindStaff(db, api)),
  };
}

test('a customer has one open ticket, and its messages are forwarded to all staff', async (t) => {
  const { db, message, press } = await openDesk(t);
  assert.match((await press(CUSTOMER, 'menu:support')).at(-1).text, /باز است/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tickets').get().n, 1);

  const calls = await message(CUSTOMER, { text: 'سلام' });
  assert.match(to(calls, CUSTOMER)[0].text, /به پشتیبانی رسید/);
  for (const staff of [OWNER, ADMIN]) {
    const [forward, card] = to(calls, staff);
    assert.equal(forward.method, 'forwardMessage');
    assert.equal(forward.from_chat_id, CUSTOMER);
    assert.deepEqual(labelsOf(card), ['پاسخ می‌دهم', 'بستن', 'تاریخچه']);
  }
  const more = await message(CUSTOMER, { voice: { file_id: 'v' } });
  assert.deepEqual(more.map((call) => call.method), ['forwardMessage', 'forwardMessage']);
});

test('a reply reaches the customer as a bot message and takes the ticket', async (t) => {
  const { history, message, reply, ticket, ...rest } = await openDesk(t);
  await message(CUSTOMER, { text: 'سلام' });
  const calls = await reply.call({ ...rest }, ADMIN, 'بفرمایید');
  const [answer] = to(calls, CUSTOMER);
  assert.equal(answer.method, 'copyMessage');
  assert.equal(answer.from_chat_id, ADMIN);
  assert.equal(ticket().handler_id, ADMIN);
  assert.equal(ticket().waiting_since, null);
  assert.match(to(calls, OWNER)[0].text, /در دست User 3/);
  assert.deepEqual(history(), [
    { from_staff: 0, sender_id: CUSTOMER, kind: 'text', text: 'سلام' },
    { from_staff: 1, sender_id: ADMIN, kind: 'text', text: 'بفرمایید' },
  ]);

  const next = await message(CUSTOMER, { text: 'ممنون' });
  assert.equal(to(next, OWNER).length, 0);
  assert.equal(to(next, ADMIN)[0].method, 'forwardMessage');
});

test('another admin cannot claim, answer, release or close a taken ticket', async (t) => {
  const desk = await openDesk(t);
  const { message, press, ticket } = desk;
  await message(CUSTOMER, { text: 'سلام' });
  await press(OWNER, 'support:claim:1');
  for (const action of ['claim', 'release', 'close']) {
    const calls = await press(ADMIN, `support:${action}:1`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].show_alert, true);
  }
  const calls = await desk.reply(ADMIN, 'من جواب می‌دهم');
  assert.equal(to(calls, CUSTOMER).length, 0);
  assert.match(calls[0].text, /در دست User 1 است/);
  assert.equal(ticket().handler_id, OWNER);

  await press(OWNER, 'support:release:1');
  await press(ADMIN, 'support:claim:1');
  assert.equal(ticket().handler_id, ADMIN);
});

test('one admin can handle several tickets and each reply goes to its own customer', async (t) => {
  const { db, message, press } = await openDesk(t);
  await message(CUSTOMER, { text: 'یک' });
  await press(20, 'menu:support');
  await message(20, { text: 'دو' });
  for (const [ticketId, customer] of [[1, CUSTOMER], [2, 20]]) {
    await press(OWNER, `support:claim:${ticketId}`);
    const { id } = db.prepare('SELECT min(message_id) AS id FROM ticket_copies WHERE chat_id = ? AND ticket_id = ?').get(OWNER, ticketId);
    const calls = await message(OWNER, { text: 'جواب', reply_to_message: { message_id: id } });
    assert.equal(calls.find((call) => call.method === 'copyMessage').chat_id, customer);
  }
});

test('ten idle minutes free the ticket, and any activity resets the timer', async (t) => {
  const { message, press, release, setMinutes, ticket } = await openDesk(t);
  await message(CUSTOMER, { text: 'سلام' });
  await press(OWNER, 'support:claim:1');
  setMinutes(9);
  await press(OWNER, 'support:view:1');
  setMinutes(18);
  assert.deepEqual(await release(), []);
  await press(ADMIN, 'support:view:1');
  setMinutes(19);
  const calls = await release();
  assert.equal(ticket().handler_id, null);
  assert.ok(to(calls, OWNER).some((call) => /بی‌فعالیتی رها شد/.test(call.text)));
  assert.deepEqual(await release(), []);
  await press(ADMIN, 'support:claim:1');
  assert.equal(ticket().handler_id, ADMIN);
});

test('closing tells the customer, and only a new ticket can follow', async (t) => {
  const desk = await openDesk(t);
  const { message, press, ticket } = desk;
  await message(CUSTOMER, { text: 'سلام' });
  const calls = await press(OWNER, 'support:close:1');
  assert.match(to(calls, CUSTOMER)[0].text, /بسته شد/);
  assert.deepEqual(await message(CUSTOMER, { text: 'هنوز هستید؟' }), []);
  assert.match((await press(ADMIN, 'support:claim:1'))[0].text, /بسته شده/);
  assert.match((await desk.reply(ADMIN, 'سلام'))[0].text, /بسته شده/);
  await press(CUSTOMER, 'menu:support');
  assert.deepEqual([ticket(1).status, ticket(2).status], ['CLOSED', 'OPEN']);
});

test('a photo is a receipt while an order waits for payment, otherwise it goes to support', async (t) => {
  const { db, message, press, setMinutes } = await openDesk(t);
  addUrls(db, 1, ['https://x.example/1']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  const photo = { photo: [{ file_id: 'p' }] };
  const sentToStaff = async () => to(await message(CUSTOMER, photo), OWNER)[0].method;

  assert.equal(await sentToStaff(), 'forwardMessage');
  await press(CUSTOMER, 'plan:1');
  setMinutes(31);
  assert.equal(await sentToStaff(), 'forwardMessage');
  await press(CUSTOMER, 'plan:1');
  assert.equal(await sentToStaff(), 'sendPhoto');
  assert.equal(await sentToStaff(), 'forwardMessage');
});

test('menu buttons and commands are not sent to support', async (t) => {
  const { command, history, message } = await openDesk(t);
  await message(CUSTOMER, { text: 'خرید سرویس' });
  await message(CUSTOMER, { text: 'حساب کاربری' });
  await command(CUSTOMER, '/start');
  await command(CUSTOMER, '/unknown');
  assert.deepEqual(history(), []);
});

test('a failed reply keeps the ticket unanswered and tells the admin', async (t) => {
  const desk = await openDesk(t);
  t.mock.method(console, 'error', () => {});
  await desk.message(CUSTOMER, { text: 'سلام' });
  desk.blocked.add(CUSTOMER);
  assert.match((await desk.reply(OWNER, 'جواب')).at(-1).text, /نرسید/);
  assert.notEqual(desk.ticket().waiting_since, null);
  assert.equal(desk.history().length, 1);
});

test('a reply to a customer wins over an unfinished rejection', async (t) => {
  const desk = await openDesk(t);
  await desk.message(CUSTOMER, { text: 'سلام' });
  desk.db.exec(`UPDATE users SET pending_step = 'reject:1' WHERE telegram_id = ${OWNER}`);
  assert.equal(to(await desk.reply(OWNER, 'جواب'), CUSTOMER)[0].method, 'copyMessage');
});

test('staff get one reminder every 5 minutes until the answer', async (t) => {
  const desk = await openDesk(t);
  const { message, press, remind, setMinutes } = desk;
  assert.deepEqual(await remind(), []);
  await message(CUSTOMER, { text: 'سلام' });
  await press(20, 'menu:support');
  await message(20, { text: 'سلام' });
  setMinutes(4);
  assert.deepEqual(await remind(), []);
  setMinutes(5);
  const calls = await remind();
  assert.deepEqual(calls.map((call) => call.chat_id), [OWNER, ADMIN]);
  assert.match(calls[0].text, /بی‌پاسخ: 2/);
  setMinutes(9);
  assert.deepEqual(await remind(), []);

  await desk.reply(OWNER, 'جواب');
  await press(OWNER, 'support:close:1');
  setMinutes(10);
  assert.deepEqual(await remind(), []);
});

test('muting lasts until the end of the day in Iran', async (t) => {
  const { message, press, remind, setMinutes } = await openDesk(t);
  await message(CUSTOMER, { text: 'سلام' });
  await press(OWNER, 'support:mute');
  setMinutes(5);
  assert.deepEqual((await remind()).map((call) => call.chat_id), [ADMIN]);
  setMinutes(5 * 60 + 30);
  assert.deepEqual((await remind()).map((call) => call.chat_id), [OWNER, ADMIN]);
});

test('the desk lists tickets, and history shows and resends every message', async (t) => {
  const { message, press } = await openDesk(t);
  // One a minute, so the spam limit stays out of the way.
  for (let i = 1; i <= 11; i++) await message(CUSTOMER, { text: `پیام ${i}`, date: START / 1000 + i * 60 });
  const desk = glassButtons(await press(OWNER, 'menu:support')).map((button) => button.text);
  assert.deepEqual(desk.slice(0, 3), ['منتظر پاسخ‌دهنده (1)', 'در حال پاسخ (0)', 'بسته‌شده (0)']);
  assert.match(glassButtons(await press(OWNER, 'support:list:waiting:0'))[0].text, /1 \| User 2 \| 18:30 \| پیام 11/);

  const first = (await press(OWNER, 'support:history:1:0')).at(-1);
  assert.ok(first.text.includes('پیام 10') && !first.text.includes('پیام 11'));
  assert.ok(labelsOf(first).includes('بعدی'));
  assert.match((await press(OWNER, 'support:history:1:1')).at(-1).text, /پیام 11/);
  assert.equal((await press(OWNER, 'support:full:1:0')).filter((call) => call.method === 'copyMessage').length, 10);
});

test('customers cannot use the desk', async (t) => {
  const { message, press, ticket } = await openDesk(t);
  await message(CUSTOMER, { text: 'سلام' });
  for (const data of ['support:desk', 'support:list:waiting:0', 'support:claim:1', 'support:close:1', 'support:history:1:0']) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  assert.equal(ticket().status, 'OPEN');
});
