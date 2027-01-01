import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls, listPlans, listServices } from '../src/repositories/catalog.js';
import { CUSTOMER, glassButtons, setup } from './helpers.js';

const plain = (text) => text.replaceAll('\u200F', '');

test('buy shows the services, and a service shows its plans with prices', async () => {
  const { message, press } = setup();
  for (const calls of [await message(CUSTOMER, { text: 'خرید سرویس' }), await press(CUSTOMER, 'menu:buy')]) {
    assert.equal(calls.at(-1).method, 'sendMessage');
    assert.deepEqual(glassButtons(calls).map((button) => plain(button.text)), [
      'سرویس معمولی (ناموجود)',
      'سرویس VIP (ناموجود)',
    ]);
  }

  const calls = await press(CUSTOMER, 'service:1');
  assert.equal(calls.at(-1).method, 'editMessageText');
  assert.deepEqual(glassButtons(calls).map((button) => plain(button.text)), [
    '10GB | 180,000 تومان (ناموجود)',
    '20GB | 320,000 تومان (ناموجود)',
    '30GB | 530,000 تومان (ناموجود)',
    '50GB | 790,000 تومان (ناموجود)',
    '100GB | 1,300,000 تومان (ناموجود)',
    '200GB | 2,400,000 تومان (ناموجود)',
    'بازگشت',
  ]);
});

test('only plans with unsold urls are available, the rest are red and cannot be bought', async () => {
  const { db, press } = setup();
  const [inStock, empty] = listPlans(db, 1);
  addUrls(db, inStock.id, ['https://x.example/1']);

  const services = glassButtons(await press(CUSTOMER, 'services'));
  assert.deepEqual(services.map((button) => button.style), [undefined, 'danger']);
  const plans = glassButtons(await press(CUSTOMER, 'service:1'));
  assert.equal(plans[0].style, undefined);
  assert.ok(plans.slice(1, 6).every((button) => button.style === 'danger'));

  assert.match((await press(CUSTOMER, `plan:${inStock.id}`))[0].text, /به‌زودی/);
  const [alert, ...rest] = await press(CUSTOMER, `plan:${empty.id}`);
  assert.equal(alert.text, 'ناموجود است.');
  assert.equal(alert.show_alert, true);
  assert.deepEqual(rest, []);
});

test('switching a plan or a service off hides its stock from customers', () => {
  const { db } = setup();
  const [plan] = listPlans(db, 1);
  addUrls(db, plan.id, ['https://x.example/1']);
  assert.equal(listServices(db)[0].in_stock, 1);

  db.exec(`UPDATE plans SET available = 0 WHERE id = ${plan.id}`);
  assert.equal(listServices(db)[0].in_stock, 0);

  db.exec('UPDATE plans SET available = 1; UPDATE services SET available = 0 WHERE id = 1');
  assert.equal(listPlans(db, 1)[0].in_stock, 0);
  assert.equal(listPlans(db, 1)[0].stock, 1);
});

test('services without plans and deleted items answer out of stock', async () => {
  const { press } = setup();
  for (const data of ['service:2', 'service:999', 'plan:999']) {
    assert.equal((await press(CUSTOMER, data))[0].text, 'ناموجود است.');
  }
});
