import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls } from '../src/repositories/catalog.js';
import { saveSetting } from '../src/repositories/settings.js';
import { countQualifiedReferrals } from '../src/repositories/users.js';
import { CUSTOMER, glassButtons, OWNER, setup } from './helpers.js';

const FRIEND = 20;
const codesIn = ({ text, entities }) => entities.map(({ offset, length }) => text.slice(offset, offset + length));

function openShop() {
  const shop = setup();
  const { command, db, message, press } = shop;
  addUrls(db, 1, ['https://x.example/1', 'https://x.example/2', 'https://x.example/3']);
  saveSetting(db, 'card', { number: '6037991234567893', holder: 'X' });
  const user = (id) => db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(id);
  return {
    ...shop,
    user,
    // The start command someone gets from this user's invite link.
    async linkOf(id) {
      await command(id, '/start');
      return `/start ${user(id).referral_code}`;
    },
    async sendReceipt(id) {
      await press(id, 'plan:1');
      await message(id, { photo: [{ file_id: 'receipt' }] });
      return db.prepare('SELECT max(id) AS id FROM orders').get().id;
    },
  };
}

test('an invite counts only after the first delivered purchase, and only once', async () => {
  const { command, db, linkOf, press, sendReceipt, user } = openShop();
  await command(FRIEND, await linkOf(CUSTOMER));
  assert.equal(user(FRIEND).referred_by, CUSTOMER);
  assert.equal(countQualifiedReferrals(db, CUSTOMER), 0);

  const rejected = await sendReceipt(FRIEND);
  await press(OWNER, `review:reject_now:${rejected}`);
  const first = await sendReceipt(FRIEND);
  assert.equal(countQualifiedReferrals(db, CUSTOMER), 0);

  await press(OWNER, `review:approve:${first}`);
  assert.equal(countQualifiedReferrals(db, CUSTOMER), 1);
  await press(OWNER, `review:approve:${await sendReceipt(FRIEND)}`);
  assert.equal(countQualifiedReferrals(db, CUSTOMER), 1);
});

test('the inviter is set only on the first start and never changes', async () => {
  const { command, linkOf, user } = openShop();
  const first = await linkOf(CUSTOMER);
  const second = await linkOf(3);

  await command(FRIEND, first);
  await command(FRIEND, second);
  assert.equal(user(FRIEND).referred_by, CUSTOMER);

  await command(21, '/start');
  await command(21, first);
  await command(CUSTOMER, first);
  await command(22, '/start wrong-code');
  for (const id of [21, CUSTOMER, 22]) assert.equal(user(id).referred_by, null);
});

test('an invite belongs to the direct inviter only', async () => {
  const { command, db, linkOf, press, sendReceipt } = openShop();
  await command(FRIEND, await linkOf(CUSTOMER));
  await command(21, await linkOf(FRIEND));
  await press(OWNER, `review:approve:${await sendReceipt(21)}`);
  assert.equal(countQualifiedReferrals(db, FRIEND), 1);
  assert.equal(countQualifiedReferrals(db, CUSTOMER), 0);
});

test('everyone has their own code, also the owner and users from before this feature', async () => {
  const { command, db, user } = openShop();
  db.exec("INSERT INTO users (telegram_id, first_name) VALUES (30, 'Old')");
  for (const id of [OWNER, CUSTOMER, 30]) await command(id, '/start');
  const codes = [OWNER, CUSTOMER, 30].map((id) => user(id).referral_code);
  assert.equal(new Set(codes).size, 3);
  assert.ok(codes.every((code) => /^[0-9a-f]{12}$/.test(code)));

  await command(CUSTOMER, '/start');
  assert.equal(user(CUSTOMER).referral_code, codes[1]);
});

test('the invite screen shows the link and a share button', async () => {
  const { message, press, user } = openShop();
  const calls = await message(CUSTOMER, { text: 'دعوت از دوستان' });
  const link = `https://t.me/test_bot?start=${user(CUSTOMER).referral_code}`;
  assert.deepEqual(codesIn(calls[0]), [link]);
  assert.equal(new URL(glassButtons(calls)[0].url).searchParams.get('url'), link);
  assert.equal((await press(CUSTOMER, 'menu:invite')).at(-1).text, calls[0].text);
});

test('the account screen shows the last delivered purchase of that user only', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-01T20:45:00Z') });
  const { message, press, sendReceipt, user } = openShop();
  const [empty] = await message(CUSTOMER, { text: 'حساب کاربری' });
  assert.match(empty.text, /هنوز خریدی ندارید/);

  await press(OWNER, `review:approve:${await sendReceipt(CUSTOMER)}`);
  await press(OWNER, `review:approve:${await sendReceipt(FRIEND)}`);
  await press(OWNER, `review:approve:${await sendReceipt(CUSTOMER)}`);
  await press(CUSTOMER, 'plan:1');

  const screen = (await press(CUSTOMER, 'menu:account')).at(-1);
  for (const part of [`آیدی تلگرام: ${CUSTOMER}`, '10GB', '180,000 تومان', '1405/10/12 ساعت 00:15', 'LOT-20270102-0003']) {
    assert.ok(screen.text.includes(part), part);
  }
  assert.deepEqual(codesIn(screen), [
    `https://t.me/test_bot?start=${user(CUSTOMER).referral_code}`,
    'https://x.example/3',
  ]);
});
