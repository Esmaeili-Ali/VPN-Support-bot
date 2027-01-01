import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls, getPlan, getService, listPlans, listServices } from '../src/repositories/catalog.js';
import { saveSoldUrl } from '../src/repositories/sold-urls.js';
import { parsePrice } from '../src/utils/money.js';
import { CUSTOMER, OWNER, glassButtons, setup } from './helpers.js';

const find = (calls, label) => glassButtons(calls).find((button) => button.text === label)?.callback_data;
const urlCount = (db) => db.prepare('SELECT count(*) AS n FROM unsold_urls').get().n;

test('customers cannot open or use the panel', async () => {
  const { db, message, press } = setup();
  assert.deepEqual(await message(CUSTOMER, { text: 'پنل مدیریت' }), []);
  for (const data of ['menu:panel', 'admin:services', 'admin:plan_on:1:0', 'admin:delete_plan:1:0', 'admin:add_urls:1']) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  await message(CUSTOMER, { text: 'https://x.example/1' });
  assert.equal(getPlan(db, 1).available, 1);
  assert.equal(urlCount(db), 0);
});

test('admins get the panel but not the welcome text button', async () => {
  const { db, press } = setup();
  await press(CUSTOMER, 'services');
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${CUSTOMER}`);
  const calls = await press(CUSTOMER, 'menu:panel');
  assert.ok(find(calls, 'سرویس‌ها و پلن‌ها'));
  assert.equal(find(calls, 'تغییر متن خوش آمدگویی'), undefined);
  assert.deepEqual(await press(CUSTOMER, 'admin:welcome'), []);
  assert.ok(find(await press(OWNER, 'menu:panel'), 'تغییر متن خوش آمدگویی'));
});

test('adding urls counts new, duplicate, sold and invalid lines over several messages', async () => {
  const { db, message, press } = setup();
  saveSoldUrl(db, { url: 'https://x.example/sold', userId: OWNER, service: 'S', plan: 'P', price: 1 });
  addUrls(db, 2, ['https://x.example/other-plan']);

  await press(OWNER, 'admin:add_urls:1');
  const text = [
    'https://x.example/a', ' https://x.example/b ', '', 'https://x.example/a',
    'https://x.example/sold', 'https://x.example/other-plan', 'ftp://x.example/c', 'hello', 'https://',
  ].join('\n');
  const [report] = await message(OWNER, { text });
  assert.match(report.text, /اضافه شد: 2\nتکراری: 3\nنامعتبر: 3/);

  const [second] = await message(OWNER, { text: 'https://x.example/d' });
  assert.match(second.text, /اضافه شد: 1/);
  assert.equal(getPlan(db, 1).stock, 3);

  await press(OWNER, 'admin:plan:1');
  await message(OWNER, { text: 'https://x.example/e' });
  assert.equal(getPlan(db, 1).stock, 3);
});

test('deleting a plan with unsold urls warns first, and cancel keeps everything', async () => {
  const { db, press } = setup();
  addUrls(db, 1, ['https://x.example/a', 'https://x.example/b']);

  const warning = await press(OWNER, 'admin:delete_plan:1');
  assert.match(warning.at(-1).text, /هنوز 2 لینک فروخته‌نشده دارد/);
  assert.ok(getPlan(db, 1));

  await press(OWNER, find(warning, 'انصراف'));
  assert.equal(getPlan(db, 1).stock, 2);

  await press(OWNER, find(warning, 'ادامه و حذف'));
  assert.equal(getPlan(db, 1), undefined);
  assert.equal(urlCount(db), 0);
});

test('proceed warns again when the number of unsold urls changed', async () => {
  const { db, press } = setup();
  const question = await press(OWNER, 'admin:delete_plan:1');
  addUrls(db, 1, ['https://x.example/a']);
  const warning = await press(OWNER, find(question, 'ادامه و حذف'));
  assert.match(warning.at(-1).text, /هنوز 1 لینک/);
  assert.ok(getPlan(db, 1));
});

test('deleting a service warns, removes its plans and keeps sold records', async () => {
  const { db, press } = setup();
  addUrls(db, 1, ['https://x.example/a']);
  saveSoldUrl(db, { url: 'https://x.example/sold', userId: OWNER, service: 'S', plan: 'P', price: 1 });

  const warning = await press(OWNER, 'admin:delete_service:1');
  assert.match(warning.at(-1).text, /هنوز 1 لینک فروخته‌نشده دارد/);
  await press(OWNER, find(warning, 'ادامه و حذف'));
  assert.equal(getService(db, 1), undefined);
  assert.equal(listPlans(db, 1).length, 0);
  assert.equal(urlCount(db), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sold_urls').get().n, 1);
});

test('an old button never acts on a newer plan', async () => {
  const { db, message, press } = setup();
  await press(OWNER, 'admin:delete_plan:6:0');
  await press(OWNER, 'admin:add_plan:1');
  await message(OWNER, { text: 'New\n1000' });
  assert.equal((await press(OWNER, 'admin:delete_plan:6:0'))[0].text, 'این مورد دیگر وجود ندارد.');
  assert.ok(listPlans(db, 1).some((plan) => plan.name === 'New'));
});

test('services and plans can be added, renamed, repriced and switched off', async () => {
  const { db, message, press } = setup();
  await press(OWNER, 'admin:add_service');
  assert.match((await message(OWNER, { text: 'سرویس VIP' }))[0].text, /قبلا ثبت شده/);
  await message(OWNER, { text: 'سرویس ویژه' });
  const { id } = listServices(db).at(-1);

  await press(OWNER, `admin:add_plan:${id}`);
  assert.match((await message(OWNER, { text: '10GB' }))[0].text, /دو خط/);
  assert.match((await message(OWNER, { text: '10GB\nارزان' }))[0].text, /قیمت باید/);
  await message(OWNER, { text: '10GB\n۱۸۰٬۰۰۰ تومان' });
  const [plan] = listPlans(db, id);
  assert.deepEqual([plan.name, plan.price], ['10GB', 180000]);

  await press(OWNER, `admin:price:${plan.id}`);
  await message(OWNER, { text: '200,000' });
  await press(OWNER, `admin:rename_plan:${plan.id}`);
  await message(OWNER, { text: '15GB' });
  await press(OWNER, `admin:plan_on:${plan.id}:0`);
  await press(OWNER, `admin:plan_on:${plan.id}:0`);
  await press(OWNER, `admin:rename_service:${id}`);
  await message(OWNER, { text: 'سرویس طلایی' });
  await press(OWNER, `admin:service_on:${id}:0`);

  const updated = getPlan(db, plan.id);
  assert.deepEqual(
    [updated.name, updated.price, updated.available, updated.service_name, updated.service_available],
    ['15GB', 200000, 0, 'سرویس طلایی', 0],
  );
});

test('an answer for a plan that was deleted meanwhile changes nothing', async () => {
  const { db, message, press } = setup();
  await press(OWNER, 'admin:add_urls:1');
  db.exec('DELETE FROM plans WHERE id = 1');
  assert.equal((await message(OWNER, { text: 'https://x.example/a' }))[0].text, 'این مورد دیگر وجود ندارد.');
  assert.equal(urlCount(db), 0);
});

test('prices accept Persian digits and separators only', () => {
  assert.equal(parsePrice('۱,۳۰۰,۰۰۰'), 1300000);
  assert.equal(parsePrice('٢٠٠٠ تومان'), 2000);
  for (const text of ['', '0', '-5', '1.5', '10x', '999999999999']) assert.equal(parsePrice(text), null);
});
