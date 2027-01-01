import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls, deletePlan } from '../src/repositories/catalog.js';
import { addOffer, enableOffer, getActiveOffer, getOffer, setOfferField, togglePlan } from '../src/repositories/offers.js';
import { saveSetting } from '../src/repositories/settings.js';
import { discountFor } from '../src/services/discounts.js';
import { iranTime, parsePersianDateTime } from '../src/utils/time.js';
import { CUSTOMER, glassButtons, LEVELS, OWNER, setup } from './helpers.js';

const START = Date.parse('2027-01-01T15:00:00Z'); // 1405/10/11 18:30 in Iran
const HOUR = 3_600_000;

function openShop(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const shop = setup();
  addUrls(shop.db, 1, ['https://x.example/1']);
  addUrls(shop.db, 2, ['https://x.example/2']);
  saveSetting(shop.db, 'card', { number: '6037991234567893', holder: 'X' });
  return {
    ...shop,
    setHours: (hours) => t.mock.timers.setTime(START + hours * HOUR),
    plans: async () => {
      const screen = (await shop.press(CUSTOMER, 'service:1')).at(-1);
      return { text: screen.text, labels: glassButtons([screen]).map((button) => button.text.replaceAll('\u200F', '')) };
    },
  };
}

test('staff create a promotion, customers see the price, percent, name and end date', async (t) => {
  const { db, message, plans, press } = openShop(t);
  await press(OWNER, 'offers:new');
  assert.match((await message(OWNER, { text: '120' }))[0].text, /درست نیست/);
  await message(OWNER, { text: '۱۵٪' });
  await press(OWNER, 'offers:edit:1:name');
  await message(OWNER, { text: 'تخفیف زمستانی' });
  await press(OWNER, 'offers:edit:1:ends_at');
  assert.match((await message(OWNER, { text: 'فردا' }))[0].text, /درست نیست/);
  await message(OWNER, { text: '۱۴۰۵/۱۰/۲۰ ۲۳:۵۹' });
  assert.equal(getOffer(db, 1).ends_at, '2027-01-10T20:29:00.000Z');
  assert.doesNotMatch((await plans()).text, /زمستانی/);

  await press(OWNER, 'offers:on:1');
  const { text, labels } = await plans();
  assert.match(text, /تخفیف زمستانی[\s\S]*تا 1405\/10\/20 ساعت 23:59/);
  assert.equal(labels[0], '10GB | 153,000 تومان | 15% تخفیف');

  await press(CUSTOMER, 'plan:1');
  const order = db.prepare('SELECT original_price, discount_percent, price, discount_source FROM orders').get();
  assert.deepEqual({ ...order }, { original_price: 180000, discount_percent: 15, price: 153000, discount_source: 'offer:1' });
  await press(OWNER, 'offers:off:1');
  assert.equal((await plans()).labels[0], '10GB | 180,000 تومان');
  assert.equal(db.prepare('SELECT price FROM orders').get().price, 153000);
});

test('a promotion starts and ends at its own times', async (t) => {
  const { db, setHours } = openShop(t);
  const { id } = addOffer(db, 10);
  setOfferField(db, id, 'starts_at', new Date(START + HOUR).toISOString());
  setOfferField(db, id, 'ends_at', new Date(START + 2 * HOUR).toISOString());
  assert.equal(enableOffer(db, id), null);
  assert.equal(getActiveOffer(db), undefined);
  setHours(1);
  assert.equal(getActiveOffer(db).id, id);
  setHours(2);
  assert.equal(getActiveOffer(db), undefined);
});

test('two promotions can never be active at the same time', async (t) => {
  const { db, press, setHours } = openShop(t);
  const at = (hours) => new Date(START + hours * HOUR).toISOString();
  const first = addOffer(db, 10).id;
  setOfferField(db, first, 'starts_at', at(5));
  setOfferField(db, first, 'ends_at', at(10));
  enableOffer(db, first);

  const second = addOffer(db, 20).id;
  assert.match((await press(OWNER, `offers:on:${second}`))[0].text, /هم‌زمان/);
  setOfferField(db, second, 'ends_at', at(5));
  assert.equal(enableOffer(db, second), null);

  const third = addOffer(db, 30).id;
  setOfferField(db, third, 'starts_at', at(9));
  assert.equal(enableOffer(db, third).reason, 'overlap');
  setHours(10);
  assert.equal(enableOffer(db, third), null);
});

test('only chosen plans get the discount, and deleting them never widens it to all plans', async (t) => {
  const { db, plans, press } = openShop(t);
  const { id } = addOffer(db, 50);
  await press(OWNER, `offers:plan:${id}:2`);
  await press(OWNER, `offers:on:${id}`);
  const { labels } = await plans();
  assert.equal(labels[0], '10GB | 180,000 تومان');
  assert.equal(labels[1], '20GB | 160,000 تومان | 50% تخفیف');

  deletePlan(db, 2);
  assert.ok((await plans()).labels.every((label) => !label.includes('تخفیف')));
  await press(OWNER, `offers:off:${id}`);
  assert.match((await press(OWNER, `offers:on:${id}`))[0].text, /حداقل یک پلن/);
});

test('a promotion that is on cannot be edited or deleted, and past dates are refused', async (t) => {
  const { db, press } = openShop(t);
  const { id } = addOffer(db, 10);
  setOfferField(db, id, 'ends_at', new Date(START - HOUR).toISOString());
  assert.match((await press(OWNER, `offers:on:${id}`))[0].text, /گذشته/);
  await press(OWNER, `offers:clear:${id}:ends_at`);
  await press(OWNER, `offers:on:${id}`);
  for (const action of [`edit:${id}:percent`, `plan:${id}:1`, `all:${id}`, `delete:${id}:yes`]) {
    assert.match((await press(OWNER, `offers:${action}`))[0].text, /اول آن را خاموش/);
  }
  assert.equal(setOfferField(db, id, 'percent', 90), false);
  await press(OWNER, `offers:off:${id}`);
  await press(OWNER, `offers:delete:${id}:yes`);
  assert.equal(getOffer(db, id), undefined);
});

test('the biggest of promotion, salesman and personal discount wins', (t) => {
  const { db } = openShop(t);
  const { id } = addOffer(db, 15);
  togglePlan(db, id, 1);
  const offer = getOffer(db, id);
  const plan = { id: 1, salesman_discount: 1 };
  const pick = (level, personal, on = plan) => discountFor({ salesman_level: level, personal_discount: personal }, on, LEVELS, offer);
  assert.deepEqual(pick(1, 0), { percent: 15, source: 'offer:1' });
  assert.deepEqual(pick(2, 5), { percent: 20, source: 'salesman' });
  assert.deepEqual(pick(2, 40), { percent: 40, source: 'personal' });
  assert.deepEqual(pick(0, 0, { id: 2, salesman_discount: 1 }), { percent: 0, source: null });
});

test('customers cannot manage promotions', async (t) => {
  const { db, press } = openShop(t);
  const { id } = addOffer(db, 10);
  for (const data of ['offers:list', 'offers:new', `offers:on:${id}`, `offers:delete:${id}:yes`]) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  assert.equal(getOffer(db, id).enabled_at, null);
});

test('persian dates are read correctly and impossible ones are refused', () => {
  assert.equal(parsePersianDateTime('1405/01/01 00:00'), '2026-03-20T20:30:00.000Z');
  assert.equal(parsePersianDateTime('1403-12-30 12:00'), '2025-03-20T08:30:00.000Z');
  assert.equal(parsePersianDateTime('1405/7/1 9:05'), '2026-09-23T05:35:00.000Z');
  for (const text of ['1405/12/30 12:00', '1405/13/01 12:00', '1405/07/31 12:00', '1405/10/20 24:00', '1405/10/20', '2027/01/01 12:00', '']) {
    assert.equal(parsePersianDateTime(text), undefined, text);
  }
  for (let day = 0; day < 800; day += 1) {
    const iso = new Date(Date.UTC(2026, 0, 1, 9, 30) + day * 24 * HOUR).toISOString();
    const { persianDate, time } = iranTime(iso);
    assert.equal(parsePersianDateTime(`${persianDate} ${time}`), iso);
  }
});
