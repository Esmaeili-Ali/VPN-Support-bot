import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls, getPlan } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { countQualifiedReferrals, findUser } from '../src/repositories/users.js';
import { discountFor } from '../src/services/discounts.js';
import { CUSTOMER, glassButtons, LEVELS, OWNER, setup } from './helpers.js';

const ADMIN = 3;
const to = (calls, chatId) => calls.filter((call) => call.chat_id === chatId);
const find = (calls, label) => glassButtons(calls).find((button) => button.text === label)?.callback_data;
const codesIn = ({ text, entities }) => entities.map(({ offset, length }) => text.slice(offset, offset + length));

async function openShop() {
  const shop = setup();
  const { command, db, message, press } = shop;
  await command(CUSTOMER, '/start');
  await command(ADMIN, '/start');
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${ADMIN}`);
  addUrls(db, 1, ['https://x.example/1', 'https://x.example/12', 'https://x.example/3']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  return {
    ...shop,
    user: (id = CUSTOMER) => findUser(db, id),
    log: () => db.prepare('SELECT actor_id, action, old_value, new_value FROM audit_log').all().map((row) => ({ ...row })),
    sold: () => db.prepare('SELECT url, user_id, price FROM sold_urls ORDER BY id').all().map((row) => ({ ...row })),
    async buy(id = CUSTOMER) {
      await press(id, 'plan:1');
      await message(id, { photo: [{ file_id: 'receipt' }] });
      await press(OWNER, `review:approve:${db.prepare('SELECT max(id) AS id FROM orders').get().id}`);
    },
  };
}

test('staff find a customer by ID or username and see the summary', async () => {
  const { buy, command, db, message, press } = await openShop();
  await buy();
  db.exec(`UPDATE users SET username = 'Sara_1' WHERE telegram_id = ${CUSTOMER}`);
  await press(ADMIN, 'customer:find');
  assert.match((await message(ADMIN, { text: 'nobody' }))[0].text, /پیدا نشد/);
  const [page] = await message(ADMIN, { text: '@sara_1' });
  for (const part of ['User 2 (@Sara_1)', 'خریدها: 1', 'جمع پرداخت: 180,000 تومان', 'دعوت‌کننده: ندارد']) {
    assert.ok(page.text.includes(part), part);
  }
  assert.match((await command(OWNER, '/user ۲'))[0].text, /آیدی: 2/);
  assert.match((await command(OWNER, '/user'))[0].text, /مثال/);

  await press(ADMIN, 'customer:find');
  assert.match((await message(ADMIN, { text: 'پنل مدیریت' })).at(-1).text, /پنل مدیریت/);
  await press(ADMIN, 'admin:price:1');
  assert.match((await command(ADMIN, '/user 2'))[0].text, /آیدی: 2/);
});

test('lists show every url, order and ticket of the customer, page by page', async () => {
  const { buy, press } = await openShop();
  for (let i = 0; i < 3; i++) await buy();
  await press(CUSTOMER, 'menu:support');
  const urls = (await press(ADMIN, `customer:urls:${CUSTOMER}:0`)).at(-1);
  assert.deepEqual(codesIn(urls), ['https://x.example/3', 'https://x.example/12', 'https://x.example/1']);
  const orders = (await press(ADMIN, `customer:orders:${CUSTOMER}:0`)).at(-1);
  assert.equal(orders.text.match(/وضعیت: تحویل شده/g).length, 3);
  assert.ok(find(await press(ADMIN, `customer:tickets:${CUSTOMER}:0`), 'بازگشت'));
  assert.match((await press(ADMIN, `customer:orders:${ADMIN}:0`)).at(-1).text, /هنوز سفارشی ندارد/);
});

test('staff ban and unban customers with the button or a command, but never staff', async () => {
  const { command, log, press, user } = await openShop();
  assert.match((await command(ADMIN, `/ban ${CUSTOMER}`))[0].text, /مسدود شد/);
  assert.equal(user().banned, 1);
  assert.match((await command(CUSTOMER, '/start'))[0].text, /مسدود شده‌اید/);
  assert.match((await command(ADMIN, `/ban ${CUSTOMER}`))[0].text, /از قبل مسدود/);
  await press(ADMIN, `customer:ban:${CUSTOMER}:0`);
  assert.equal(user().banned, 0);

  for (const id of [OWNER, ADMIN]) {
    assert.match((await command(ADMIN, `/ban ${id}`))[0].text, /نمی‌توان مسدود/);
    await press(ADMIN, `customer:ban:${id}:1`);
    assert.equal(user(id).banned, 0);
  }
  assert.match((await command(ADMIN, '/ban'))[0].text, /مثال/);
  assert.match((await command(ADMIN, '/unban 999'))[0].text, /پیدا نشد/);
  assert.deepEqual(log().map((row) => [row.action, row.new_value]), [['banned', '1'], ['banned', '0']]);
});

test('only owners set a personal discount, and it lowers the price', async () => {
  const { db, log, message, press, user } = await openShop();
  assert.equal(find(await press(ADMIN, `customer:view:${CUSTOMER}`), 'تخفیف شخصی'), undefined);
  assert.deepEqual(await press(ADMIN, `customer:discount:${CUSTOMER}`), []);

  await press(OWNER, `customer:discount:${CUSTOMER}`);
  assert.match((await message(OWNER, { text: '100' }))[0].text, /0 تا 99/);
  await message(OWNER, { text: '۲۵٪' });
  assert.equal(user().personal_discount, 25);
  assert.match((await press(CUSTOMER, 'menu:account')).at(-1).text, /تخفیف شما: 25%/);
  await press(CUSTOMER, 'plan:1');
  assert.equal(db.prepare('SELECT price FROM orders').get().price, 135000);

  await press(OWNER, `customer:discount:${CUSTOMER}`);
  await message(OWNER, { text: '0' });
  assert.doesNotMatch((await press(CUSTOMER, 'menu:account')).at(-1).text, /تخفیف/);
  assert.deepEqual(log().map((row) => [row.old_value, row.new_value]), [['0', '25'], ['25', '0']]);
});

test('discounts do not add up, the biggest wins', () => {
  const on = { salesman_discount: 1 };
  const off = { salesman_discount: 0 };
  assert.equal(discountFor({ salesman_level: 2, personal_discount: 15 }, on, LEVELS).percent, 20);
  assert.equal(discountFor({ salesman_level: 1, personal_discount: 15 }, on, LEVELS).percent, 15);
  assert.equal(discountFor({ salesman_level: 2, personal_discount: 15 }, off, LEVELS).percent, 15);
  assert.equal(discountFor({ salesman_level: 0, personal_discount: 0 }, on, LEVELS).percent, 0);
});

test('a given url is saved for free, sent once, and does not count as a purchase or invite', async () => {
  const { db, log, press, sold } = await openShop();
  db.exec(`UPDATE users SET referred_by = ${OWNER} WHERE telegram_id = ${CUSTOMER}`);
  assert.equal(glassButtons(await press(ADMIN, `customer:plans:${CUSTOMER}`)).length, 2);
  const confirm = find(await press(ADMIN, `customer:confirm:${CUSTOMER}:1`), 'بله، بفرست');
  assert.equal(sold().length, 0);

  const calls = await press(ADMIN, confirm);
  assert.deepEqual(codesIn(to(calls, CUSTOMER)[0]), ['https://x.example/1']);
  assert.match((await press(ADMIN, confirm))[0].text, /انجام نشد/);
  assert.deepEqual(sold(), [{ url: 'https://x.example/1', user_id: CUSTOMER, price: 0 }]);
  assert.equal(getPlan(db, 1).stock, 2);
  assert.equal(countQualifiedReferrals(db, OWNER), 0);
  assert.deepEqual(log(), [{ actor_id: ADMIN, action: 'url_given', old_value: null, new_value: 'sold_url:1' }]);
});

test('a given url that did not arrive can be sent again without using another one', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { blocked, press, sold } = await openShop();
  blocked.add(CUSTOMER);
  const confirm = find(await press(ADMIN, `customer:confirm:${CUSTOMER}:1`), 'بله، بفرست');
  const failed = await press(ADMIN, confirm);
  assert.match(failed.at(-1).text, /به او نرسید/);
  blocked.clear();
  const calls = await press(ADMIN, find(failed, 'ارسال دوباره'));
  assert.deepEqual(codesIn(to(calls, CUSTOMER)[0]), ['https://x.example/1']);
  assert.equal(sold().length, 1);
  assert.match((await press(ADMIN, `customer:resend:${OWNER}:1`))[0].text, /پیدا نشد/);
});

test('help fits the role, and customers cannot use staff commands or pages', async () => {
  const { command, press, user } = await openShop();
  assert.match((await command(ADMIN, '/help'))[0].text, /\/ban/);
  assert.doesNotMatch((await command(CUSTOMER, '/help'))[0].text, /\/ban|\/user/);
  for (const text of [`/ban ${CUSTOMER}`, `/user ${CUSTOMER}`, `/unban ${CUSTOMER}`]) {
    assert.deepEqual(await command(CUSTOMER, text), []);
  }
  for (const data of ['customer:find', `customer:view:${CUSTOMER}`, `customer:give:${CUSTOMER}:1-0`, `customer:discount:${CUSTOMER}`]) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  assert.equal(user().personal_discount, 0);
});
