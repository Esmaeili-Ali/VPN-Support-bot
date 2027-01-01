import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { findUser } from '../src/repositories/users.js';
import { proposePromotions } from '../src/services/promotions.js';
import { discountedPrice } from '../src/utils/money.js';
import { CUSTOMER, glassButtons, LEVELS, OWNER, setup } from './helpers.js';

// The made-up test levels need 1, 2 and 4 invites for 10%, 20% and 30%.
async function openShop() {
  const shop = setup();
  const { api, capture, command, db } = shop;
  await command(CUSTOMER, '/start');
  addUrls(db, 1, ['https://x.example/1', 'https://x.example/2']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  let friend = 100;
  return {
    ...shop,
    user: (id = CUSTOMER) => findUser(db, id),
    log: () => db.prepare('SELECT action, target, old_value, new_value FROM audit_log ORDER BY id').all().map((row) => ({ ...row })),
    propose: () => capture(() => proposePromotions(db, api, LEVELS)),
    addInvites(count) {
      for (let i = 0; i < count; i++) {
        friend += 1;
        db.exec(`INSERT INTO users (telegram_id, referred_by) VALUES (${friend}, ${CUSTOMER});
          INSERT INTO orders (tracking_number, user_id, service, plan, price, card_number, card_holder, status, created_at, expires_at)
          VALUES ('T-${friend}', ${friend}, 'S', 'P', 1, '1', 'X', 'COMPLETED', '', '')`);
      }
    },
  };
}

const find = (calls, label) => glassButtons(calls).find((button) => button.text === label)?.callback_data;

test('reaching a level asks the owner once and the customer hears nothing until approval', async () => {
  const { addInvites, log, press, propose, user } = await openShop();
  assert.deepEqual(await propose(), []);
  addInvites(1);
  const asked = await propose();
  assert.deepEqual(asked.map((call) => call.chat_id), [OWNER]);
  assert.match(asked[0].text, /به سطح 1/);
  assert.equal(user().salesman_level, 0);
  assert.doesNotMatch((await press(CUSTOMER, 'menu:account')).at(-1).text, /سطح|تخفیف/);
  assert.deepEqual(await propose(), []);

  const approved = await press(OWNER, find(asked, 'تایید'));
  assert.equal(user().salesman_level, 1);
  assert.equal(approved.find((call) => call.chat_id === CUSTOMER && call.method === 'sendMessage').text,
    'تبریک! از این به بعد روی خریدهای خود 10% تخفیف دارید.');
  assert.match((await press(CUSTOMER, 'menu:account')).at(-1).text, /سطح فروشنده: 1\nتخفیف شما: 10%/);
  assert.match((await press(OWNER, find(asked, 'تایید')))[0].text, /قبلا بررسی شده/);
  assert.deepEqual(log(), [{ action: 'promotion_approved', target: `user:${CUSTOMER}`, old_value: '0', new_value: '1' }]);
});

test('a declined level is not asked again, only the next one', async () => {
  const { addInvites, press, propose, user } = await openShop();
  addInvites(1);
  const calls = await press(OWNER, find(await propose(), 'رد'));
  assert.ok(calls.every((call) => call.chat_id !== CUSTOMER));
  assert.equal(user().salesman_level, 0);
  assert.deepEqual(await propose(), []);
  addInvites(1);
  assert.match((await propose())[0].text, /به سطح 2/);
});

test('an old request stops working when a higher level is reached', async () => {
  const { addInvites, press, propose, user } = await openShop();
  addInvites(1);
  const old = find(await propose(), 'تایید');
  addInvites(1);
  const current = find(await propose(), 'تایید');
  assert.match((await press(OWNER, old))[0].text, /قبلا بررسی شده/);
  assert.equal(user().salesman_level, 0);
  await press(OWNER, current);
  assert.equal(user().salesman_level, 2);
});

test('a demoted salesman is asked about again only at the next level', async () => {
  const { addInvites, log, press, propose, user } = await openShop();
  await press(OWNER, `team:level:${CUSTOMER}:3`);
  addInvites(2);
  assert.deepEqual(await propose(), []);
  await press(OWNER, `team:level:${CUSTOMER}:0`);
  assert.equal(user().salesman_level, 0);
  assert.deepEqual(await propose(), []);
  addInvites(2);
  assert.match((await propose())[0].text, /به سطح 3/);
  assert.deepEqual(log().map((row) => [row.old_value, row.new_value]), [['0', '3'], ['3', '0']]);
});

test('a missed request can be opened from the panel', async (t) => {
  const { addInvites, blocked, press, propose } = await openShop();
  assert.match((await press(OWNER, 'team:promotions'))[0].text, /نیست/);
  addInvites(1);
  t.mock.method(console, 'error', () => {});
  blocked.add(OWNER);
  await propose();
  blocked.clear();
  assert.ok(find(await press(OWNER, 'team:promotions'), 'تایید'));
});

test('a salesman pays less, and the order keeps the discount it was made with', async () => {
  const { db, press } = await openShop();
  const order = () => ({ ...db.prepare('SELECT original_price, discount_percent, price FROM orders ORDER BY id DESC').get() });
  await press(OWNER, `team:level:${CUSTOMER}:2`);
  assert.ok(glassButtons(await press(CUSTOMER, 'service:1'))[0].text.includes('144,000 تومان'));

  const { text } = (await press(CUSTOMER, 'plan:1')).at(-1);
  assert.match(text, /قیمت اصلی: 180,000 تومان\nتخفیف: 20%\nمبلغ: 144,000 تومان/);
  assert.deepEqual(order(), { original_price: 180000, discount_percent: 20, price: 144000 });

  await press(OWNER, `team:level:${CUSTOMER}:0`);
  assert.equal(order().price, 144000);
  await press(OWNER, 'plan:1');
  assert.deepEqual(order(), { original_price: 180000, discount_percent: 0, price: 180000 });
});

test('the salesman discount can be switched off for one plan', async () => {
  const { press } = await openShop();
  await press(OWNER, `team:level:${CUSTOMER}:1`);
  await press(OWNER, 'admin:discount_on:1:0');
  const [first, second] = glassButtons(await press(CUSTOMER, 'service:1'));
  assert.ok(first.text.includes('180,000 تومان'));
  assert.ok(second.text.includes('288,000 تومان'));
});

test('the owner adds and removes an admin', async () => {
  const { log, message, press, user } = await openShop();
  await press(OWNER, 'team:add_admin');
  assert.match((await message(OWNER, { text: '999' }))[0].text, /پیدا نشد/);
  await message(OWNER, { text: '۲' });
  assert.equal(user().role, 'admin');
  assert.ok(find(await press(CUSTOMER, 'menu:panel'), 'کارت بانکی'));

  await press(OWNER, 'team:add_admin');
  assert.match((await message(OWNER, { text: String(OWNER) }))[0].text, /از قبل مدیر یا مالک/);
  assert.equal(user(OWNER).role, 'owner');

  const calls = await press(OWNER, `team:remove_admin:${CUSTOMER}`);
  assert.ok(calls.every((call) => call.chat_id !== CUSTOMER));
  assert.equal(user().role, 'customer');
  assert.deepEqual(await press(CUSTOMER, 'menu:panel'), []);
  await press(OWNER, `team:remove_admin:${OWNER}`);
  assert.equal(user(OWNER).role, 'owner');
  assert.deepEqual(log().map((row) => [row.action, row.new_value]), [['role', 'admin'], ['role', 'customer']]);
});

test('admins and customers cannot manage the team', async () => {
  const { addInvites, db, message, press, propose, user } = await openShop();
  addInvites(1);
  await propose();
  for (const role of ['customer', 'admin']) {
    db.exec(`UPDATE users SET role = '${role}' WHERE telegram_id = ${CUSTOMER}`);
    for (const data of ['team:admins', 'team:add_admin', `team:level:${CUSTOMER}:3`, `team:promote:${CUSTOMER}:1`]) {
      assert.deepEqual(await press(CUSTOMER, data), []);
    }
    await message(CUSTOMER, { text: '101' });
    assert.equal(user().salesman_level, 0);
    assert.equal(user(101).role, 'customer');
  }
  assert.equal(find(await press(CUSTOMER, 'menu:panel'), 'مدیران'), undefined);
});

test('discounted prices round to the nearest toman', () => {
  assert.equal(discountedPrice(999, 10), 899);
  assert.equal(discountedPrice(995, 10), 896);
  assert.equal(discountedPrice(180000, 0), 180000);
});
