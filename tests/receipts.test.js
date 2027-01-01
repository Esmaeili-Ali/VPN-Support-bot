import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expireOrders } from '../src/jobs/expire-orders.js';
import { addUrls, deletePlan } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { announceMissedReceipts, deliverDueOrders } from '../src/services/receipts.js';
import { CUSTOMER, OWNER, setup } from './helpers.js';

const ADMIN = 3;
const START = Date.parse('2027-01-01T15:00:00Z');
const MINUTE = 60_000;
const URL_1 = 'https://x.example/1';
const photo = (id = 'receipt') => ({ photo: [{ file_id: `${id}-small` }, { file_id: id }] });
const to = (calls, chatId) => calls.filter((call) => call.chat_id === chatId);

// Two staff members, one URL in plan 1, and a clock that only moves when told to.
async function openShop(t, urls = [URL_1]) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const shop = setup();
  const { db, message, press } = shop;
  await message(ADMIN, { text: 'hi' });
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${ADMIN}`);
  addUrls(db, 1, urls);
  addUrls(db, 2, ['https://x.example/plan-2']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  return {
    ...shop,
    order: (id = 1) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id),
    sold: () => db.prepare('SELECT url, user_id, plan, price FROM sold_urls ORDER BY id').all().map((row) => ({ ...row })),
    unsold: () => db.prepare('SELECT count(*) AS n FROM unsold_urls WHERE plan_id = 1').get().n,
    setMinutes: (minutes) => t.mock.timers.setTime(START + minutes * MINUTE),
    async buy(userId = CUSTOMER) {
      await press(userId, 'plan:1');
      return message(userId, photo());
    },
  };
}

test('the first photo is the receipt and goes to all staff, later photos are ignored', async (t) => {
  const { buy, message, order } = await openShop(t);
  const calls = await buy();
  assert.match(to(calls, CUSTOMER)[0].text, /دریافت شد/);
  for (const staff of [OWNER, ADMIN]) {
    const [sent] = to(calls, staff);
    assert.equal(sent.method, 'sendPhoto');
    assert.equal(sent.photo, 'receipt');
    for (const part of ['LOT-20270101-0001', String(CUSTOMER), '10GB', '180,000 تومان']) {
      assert.ok(sent.caption.includes(part), part);
    }
  }
  assert.deepEqual(await message(CUSTOMER, photo('second')), []);
  assert.equal(order().receipt_file_id, 'receipt');
});

test('files, photos without an order and late photos are not receipts', async (t) => {
  const { message, order, press, setMinutes } = await openShop(t);
  assert.match((await message(CUSTOMER, photo()))[0].text, /پلن انتخاب کنید/);
  await press(CUSTOMER, 'plan:1');
  assert.match((await message(CUSTOMER, { document: { file_id: 'file' } }))[0].text, /به صورت عکس/);
  setMinutes(30);
  assert.match((await message(CUSTOMER, photo()))[0].text, /مهلت سفارش/);
  assert.equal(order().receipt_file_id, null);
});

test('a receipt sent in time counts even if the bot was off and the order already expired', async (t) => {
  const { api, db, message, order, press, setMinutes } = await openShop(t);
  await press(CUSTOMER, 'plan:1');
  setMinutes(120);
  await expireOrders(db, api);
  assert.equal(order().status, 'EXPIRED');
  await message(CUSTOMER, { ...photo(), date: (START + 29 * MINUTE) / 1000 });
  assert.equal(order().status, 'RECEIPT_SUBMITTED');
});

test('a submitted receipt never expires and blocks new orders until it is reviewed', async (t) => {
  const { api, buy, db, order, press, setMinutes } = await openShop(t, [URL_1, 'https://x.example/b']);
  await buy();
  setMinutes(600);
  await expireOrders(db, api);
  assert.equal(order().status, 'RECEIPT_SUBMITTED');

  const [blocked, ...rest] = await press(CUSTOMER, 'plan:2');
  assert.match(blocked.text, /در انتظار بررسی/);
  assert.deepEqual(rest, []);
  assert.equal(order(2), undefined);

  await press(OWNER, 'review:approve:1');
  await press(CUSTOMER, 'plan:2');
  assert.equal(order(2).status, 'AWAITING_RECEIPT');
});

test('approving delivers one url, records the sale and updates every staff copy', async (t) => {
  const { buy, order, press, sold, unsold } = await openShop(t);
  await buy();
  const calls = await press(ADMIN, 'review:approve:1');

  const [delivery] = to(calls, CUSTOMER);
  const [{ type, offset, length }] = delivery.entities;
  assert.equal(type, 'code');
  assert.equal(delivery.text.slice(offset, offset + length), URL_1);
  assert.deepEqual(sold(), [{ url: URL_1, user_id: CUSTOMER, plan: '10GB', price: 180000 }]);
  assert.equal(unsold(), 0);
  assert.equal(order().status, 'COMPLETED');
  assert.equal(order().reviewed_by, ADMIN);
  for (const staff of [OWNER, ADMIN]) {
    const [edited] = to(calls, staff);
    assert.equal(edited.method, 'editMessageCaption');
    assert.match(edited.caption, /تایید شد توسط User 3/);
    assert.equal(edited.reply_markup, undefined);
  }
});

test('only the first decision counts', async (t) => {
  const { buy, message, order, press, sold } = await openShop(t, [URL_1, 'https://x.example/b']);
  await buy();
  await press(OWNER, 'review:reject:1');
  await press(ADMIN, 'review:approve:1');
  for (const data of ['review:approve:1', 'review:reject:1']) {
    const calls = await press(OWNER, data);
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /قبلا بررسی شده/);
  }
  await press(OWNER, 'review:reject_now:1');
  await message(OWNER, { text: 'دلیل' });
  assert.equal(order().status, 'COMPLETED');
  assert.equal(sold().length, 1);
});

test('two customers approved together get different urls, and the next one gets none', async (t) => {
  const { buy, order, press, sold } = await openShop(t, [URL_1, 'https://x.example/b']);
  await buy(10);
  await buy(11);
  await buy(12);
  await Promise.all([press(OWNER, 'review:approve:1'), press(ADMIN, 'review:approve:2')]);
  assert.equal(new Set(sold().map((row) => row.url)).size, 2);

  const calls = await press(OWNER, 'review:approve:3');
  assert.equal(order(3).status, 'APPROVED_OUT_OF_STOCK');
  assert.match(to(calls, 12)[0].text, /تمام شده است[\s\S]*پشتیبانی/);
  for (const staff of [OWNER, ADMIN]) {
    assert.ok(to(calls, staff).some((call) => call.method === 'sendMessage' && /تمام شده است/.test(call.text)));
  }
  assert.equal(sold().length, 2);
});

test('approving after the plan was deleted takes the out of stock path', async (t) => {
  const { buy, db, order, press } = await openShop(t);
  await buy();
  deletePlan(db, 1);
  await press(OWNER, 'review:approve:1');
  assert.equal(order().status, 'APPROVED_OUT_OF_STOCK');
});

test('a failed delivery is retried later with the same url', async (t) => {
  const { api, blocked, buy, capture, db, order, press, setMinutes, sold } = await openShop(t, [URL_1, 'https://x.example/b']);
  t.mock.method(console, 'error', () => {});
  await buy();
  blocked.add(CUSTOMER);
  const calls = await press(OWNER, 'review:approve:1');
  assert.equal(order().status, 'APPROVED_PENDING_DELIVERY');
  assert.match(to(calls, OWNER)[0].caption, /هنوز به مشتری نرسیده/);

  blocked.delete(CUSTOMER);
  const retry = () => capture(() => deliverDueOrders(db, api));
  assert.deepEqual(await retry(), []);
  setMinutes(1);
  const retried = await retry();
  assert.ok(to(retried, CUSTOMER)[0].text.endsWith(URL_1));
  assert.match(to(retried, OWNER)[0].caption, /لینک به مشتری رسید/);
  assert.equal(order().status, 'COMPLETED');
  assert.equal(sold().length, 1);
  setMinutes(600);
  assert.deepEqual(await retry(), []);
});

test('rejecting tells the customer the reason and lets them order again', async (t) => {
  const { buy, message, order, press, sold, unsold } = await openShop(t);
  await buy();
  await press(OWNER, 'review:reject:1');
  assert.match((await message(OWNER, { text: 'x'.repeat(501) }))[0].text, /حداکثر 500/);
  const calls = await message(OWNER, { text: 'مبلغ کم است' });
  assert.match(to(calls, CUSTOMER)[0].text, /تایید نشد[\s\S]*دلیل: مبلغ کم است/);
  assert.match(to(calls, ADMIN)[0].caption, /رد شد توسط User 1/);
  assert.equal(order().status, 'REJECTED');
  assert.deepEqual([sold().length, unsold()], [0, 1]);

  await buy();
  const silent = await press(OWNER, 'review:reject_now:2');
  assert.doesNotMatch(to(silent, CUSTOMER)[0].text, /دلیل/);
});

test('cancelling a rejection keeps the receipt waiting', async (t) => {
  const { buy, message, order, press } = await openShop(t);
  await buy();
  await press(OWNER, 'review:reject:1');
  await press(OWNER, 'review:cancel');
  await message(OWNER, { text: 'دلیل' });
  assert.equal(order().status, 'RECEIPT_SUBMITTED');
});

test('customers cannot review receipts, and orders without a receipt cannot be reviewed', async (t) => {
  const { message, order, press } = await openShop(t);
  await press(CUSTOMER, 'plan:1');
  await press(OWNER, 'review:approve:1');
  await press(OWNER, 'review:reject_now:1');
  assert.equal(order().status, 'AWAITING_RECEIPT');
  await message(CUSTOMER, photo());
  for (const data of ['review:approve:1', 'review:reject_now:1', 'review:list']) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  assert.equal(order().status, 'RECEIPT_SUBMITTED');
});

test('a receipt that reached no staff is sent again, and the panel can list it', async (t) => {
  const { api, blocked, buy, capture, db, press, setMinutes } = await openShop(t);
  t.mock.method(console, 'error', () => {});
  blocked.add(OWNER).add(ADMIN);
  await buy();
  blocked.clear();
  const resend = () => capture(() => announceMissedReceipts(db, api));
  assert.deepEqual(await resend(), []);
  setMinutes(2);
  assert.deepEqual((await resend()).map((call) => call.chat_id), [OWNER, ADMIN]);
  assert.deepEqual(await resend(), []);

  const listed = await press(OWNER, 'review:list');
  assert.equal(listed.at(-1).photo, 'receipt');
  await press(OWNER, 'review:approve:1');
  assert.match((await press(OWNER, 'review:list'))[0].text, /نیست/);
});

test('a button pressed while the bot was off still does its job', async (t) => {
  const { api, buy, order, press } = await openShop(t);
  await buy();
  api.config.use((prev, method, payload, signal) =>
    method === 'answerCallbackQuery'
      ? { ok: false, error_code: 400, description: 'Bad Request: query is too old and response timeout expired' }
      : prev(method, payload, signal),
  );
  await press(OWNER, 'review:approve:1');
  assert.equal(order().status, 'COMPLETED');
});
