import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expireOrders } from '../src/jobs/expire-orders.js';
import { addUrls, setPlanPrice } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { parseCardNumber } from '../src/utils/card.js';
import { CUSTOMER, glassButtons, OWNER, setup } from './helpers.js';

const CARD = { number: '6037991234567893', holder: 'علی رضایی' };
const MINUTE = 60_000;

// Plans 1 and 2 are in stock, and the card is set.
function openShop() {
  const shop = setup();
  addUrls(shop.db, 1, ['https://x.example/1']);
  addUrls(shop.db, 2, ['https://x.example/2']);
  saveSetting(shop.db, 'card', CARD);
  const orders = () => shop.db.prepare('SELECT * FROM orders ORDER BY id').all();
  return { ...shop, orders };
}

const freeze = (t, now) => t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });

test('choosing an available plan creates an order and shows how to pay', async (t) => {
  freeze(t, '2027-01-01T15:00:00Z');
  const { orders, press } = openShop();
  const calls = await press(CUSTOMER, 'plan:1');

  const [order] = orders();
  assert.partialDeepStrictEqual({ ...order }, {
    id: 1,
    tracking_number: 'LOT-20270101-0001',
    user_id: CUSTOMER,
    plan_id: 1,
    service: 'سرویس معمولی',
    plan: '10GB',
    price: 180000,
    card_number: CARD.number,
    card_holder: CARD.holder,
    status: 'AWAITING_RECEIPT',
    created_at: '2027-01-01T15:00:00.000Z',
    expires_at: '2027-01-01T15:30:00.000Z',
  });
  const { text } = calls.at(-1);
  for (const part of ['LOT-20270101-0001', '180,000 تومان', '6037 9912 3456 7893', CARD.holder, 'ساعت 19:00']) {
    assert.ok(text.includes(part), `missing: ${part}`);
  }
  assert.deepEqual(glassButtons(calls)[0].copy_text, { text: CARD.number });
});

test('no order without stock or without a bank card', async () => {
  const { db, orders, press } = openShop();
  assert.equal((await press(CUSTOMER, 'plan:3'))[0].text, 'ناموجود است.');
  db.exec("DELETE FROM settings WHERE key = 'card'");
  const calls = await press(CUSTOMER, 'plan:1');
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /پرداخت ممکن نیست/);
  assert.equal(orders().length, 0);
});

test('tracking numbers count up and start again at midnight in Iran', async (t) => {
  freeze(t, '2026-12-31T20:29:00Z');
  const { orders, press } = openShop();
  await press(10, 'plan:1');
  await press(11, 'plan:1');
  t.mock.timers.setTime(Date.parse('2026-12-31T20:30:00Z'));
  await press(12, 'plan:1');
  assert.deepEqual(orders().map((order) => order.tracking_number), [
    'LOT-20261231-0001',
    'LOT-20261231-0002',
    'LOT-20270101-0001',
  ]);
});

test('the same plan shows the same order, another plan replaces it', async () => {
  const { orders, press } = openShop();
  const first = await press(CUSTOMER, 'plan:1');
  const again = await press(CUSTOMER, 'plan:1');
  assert.equal(again.at(-1).text, first.at(-1).text);
  assert.equal(orders().length, 1);

  await press(CUSTOMER, 'plan:2');
  await press(OWNER, 'plan:1');
  assert.deepEqual(orders().map((order) => [order.user_id, order.plan, order.status]), [
    [CUSTOMER, '10GB', 'REPLACED'],
    [CUSTOMER, '20GB', 'AWAITING_RECEIPT'],
    [OWNER, '10GB', 'AWAITING_RECEIPT'],
  ]);
});

test('later price and card changes do not touch an existing order', async () => {
  const { db, orders, press } = openShop();
  await press(CUSTOMER, 'plan:1');
  setPlanPrice(db, 1, 999);
  saveSetting(db, 'card', { number: '0000000000000000', holder: 'X' });
  assert.equal(orders()[0].price, 180000);
  assert.ok((await press(CUSTOMER, 'plan:1')).at(-1).text.includes('6037 9912 3456 7893'));
});

test('an order expires once after 30 minutes and the customer is told', async (t) => {
  freeze(t, '2027-01-01T15:00:00Z');
  const { api, capture, db, orders, press } = openShop();
  await press(CUSTOMER, 'plan:1');
  const sweep = () => capture(() => expireOrders(db, api));

  t.mock.timers.setTime(Date.parse('2027-01-01T15:00:00Z') + 30 * MINUTE - 1);
  assert.deepEqual(await sweep(), []);

  t.mock.timers.setTime(Date.parse('2027-01-01T15:00:00Z') + 30 * MINUTE);
  const [notice, ...rest] = await sweep();
  assert.equal(notice.chat_id, CUSTOMER);
  assert.match(notice.text, /LOT-20270101-0001 منقضی شد/);
  assert.deepEqual(rest, []);
  assert.equal(orders()[0].status, 'EXPIRED');
  assert.deepEqual(await sweep(), []);

  await press(CUSTOMER, 'plan:1');
  assert.deepEqual(orders().map((order) => order.status), ['EXPIRED', 'AWAITING_RECEIPT']);
});

test('one customer who blocked the bot does not stop the other notices', async (t) => {
  freeze(t, '2027-01-01T15:00:00Z');
  const { db, orders, press } = openShop();
  await press(10, 'plan:1');
  await press(11, 'plan:1');
  t.mock.timers.setTime(Date.parse('2027-01-01T16:00:00Z'));
  const log = t.mock.method(console, 'error', () => {});
  const told = [];
  await expireOrders(db, {
    async sendMessage(userId) {
      if (userId === 10) throw new Error('blocked');
      told.push(userId);
    },
  });
  assert.deepEqual(told, [11]);
  assert.equal(log.mock.callCount(), 1);
  assert.ok(orders().every((order) => order.status === 'EXPIRED'));
});

test('staff set the bank card and the change is logged', async () => {
  const { db, message, press } = setup();
  const card = () => JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'card'").get()?.value ?? 'null');

  await press(CUSTOMER, 'admin:edit_card');
  await message(CUSTOMER, { text: '6037991234567893\nدزد' });
  assert.equal(card(), null);

  await press(OWNER, 'admin:edit_card');
  assert.match((await message(OWNER, { text: '6037991234567894\nعلی رضایی' }))[0].text, /شماره کارت درست نیست/);
  assert.match((await message(OWNER, { text: '6037991234567893' }))[0].text, /دو خط/);
  await message(OWNER, { text: '۶۰۳۷-۹۹۱۲-۳۴۵۶-۷۸۹۳\nعلی رضایی' });
  assert.deepEqual(card(), CARD);

  const [log] = db.prepare('SELECT actor_id, action, old_value, new_value FROM audit_log').all();
  assert.deepEqual({ ...log }, {
    actor_id: OWNER,
    action: 'card',
    old_value: null,
    new_value: '6037991234567893 علی رضایی',
  });
});

test('price changes are logged', async () => {
  const { db, message, press } = setup();
  await press(OWNER, 'admin:price:1');
  await message(OWNER, { text: '200000' });
  const log = db.prepare('SELECT action, target, old_value, new_value FROM audit_log').get();
  assert.deepEqual({ ...log }, { action: 'price', target: 'plan:1', old_value: '180000', new_value: '200000' });
});

test('card numbers need 16 digits and a valid checksum', () => {
  assert.equal(parseCardNumber('6037 9912 3456 7893'), CARD.number);
  for (const text of ['', '6037', '6037991234567894', '603799123456789a', '60379912345678930']) {
    assert.equal(parseCardNumber(text), null);
  }
});
