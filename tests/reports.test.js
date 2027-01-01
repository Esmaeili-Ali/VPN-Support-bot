import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUrls, takeUnsoldUrl } from '../src/repositories/catalog.js';
import { dailyReport, sendReports, weeklyReport } from '../src/services/reports.js';
import { warnStock } from '../src/services/stock-alerts.js';
import { CUSTOMER, OWNER, setup } from './helpers.js';

const ADMIN = 3;
// 2027-01-02 is a Saturday. Times are given in Iran time.
const iran = (date, time) => new Date(`${date}T${time}:00+03:30`);

function open(t, date, time) {
  t.mock.timers.enable({ apis: ['Date'], now: iran(date, time) });
  const bot = setup();
  const { api, capture, db } = bot;
  let order = 0;
  return {
    ...bot,
    goTo: (day, clock) => t.mock.timers.setTime(iran(day, clock).getTime()),
    reports: () => capture(() => sendReports(db, api)),
    warnings: () => capture(() => warnStock(db, api)),
    addUser: (id, fields = '') => db.exec(`INSERT INTO users (telegram_id, first_name, joined_at) VALUES (${id}, 'U${id}', '2026-01-01');
      ${fields && `UPDATE users SET ${fields} WHERE telegram_id = ${id}`}`),
    addOrder(userId, deliveredAt, { plan = '10GB', price = 100, original = price, status = 'COMPLETED' } = {}) {
      order += 1;
      db.prepare(
        `INSERT INTO orders (tracking_number, user_id, service, plan, original_price, price, card_number, card_holder, status, created_at, expires_at, delivered_at)
         VALUES (?, ?, 'S', ?, ?, ?, '1', 'X', ?, '', '', ?)`,
      ).run(`T-${order}`, userId, plan, original, price, status, deliveredAt.toISOString());
    },
  };
}

test('the daily report counts delivered orders only, from 23:59 to 23:59 in Iran', (t) => {
  const { addOrder, addUser, db } = open(t, '2027-01-05', '12:00');
  addUser(20, 'referred_by = 1');
  addUser(21);
  addOrder(20, iran('2027-01-04', '23:58'), { price: 7 });
  addOrder(21, iran('2027-01-04', '23:59'), { price: 1000, original: 1500 });
  addOrder(21, iran('2027-01-05', '23:58'), { price: 2000, plan: '20GB' });
  addOrder(21, iran('2027-01-05', '10:00'), { price: 2000, plan: '20GB' });
  addOrder(21, iran('2027-01-05', '23:59'), { price: 9 });
  for (const status of ['REJECTED', 'EXPIRED', 'RECEIPT_SUBMITTED', 'APPROVED_PENDING_DELIVERY', 'APPROVED_OUT_OF_STOCK']) {
    addOrder(21, iran('2027-01-05', '10:00'), { price: 50_000, status });
  }
  const text = dailyReport(db, '2027-01-05');
  for (const part of [
    'گزارش روزانه 1405/10/15', 'درآمد: 5,000 تومان', 'فروش تحویل‌شده: 3', 'جمع تخفیف‌ها: 500 تومان',
    'پرفروش‌ترین پلن: S، 20GB', '• S، 20GB: 2 عدد، 4,000 تومان', 'دعوت‌های موفق جدید: 0', 'رسید منتظر بررسی: 1',
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.match(dailyReport(db, '2027-01-04'), /دعوت‌های موفق جدید: 1/);
});

test('the weekly report covers Saturday to Friday and finds the best customer and salesman', (t) => {
  const { addOrder, addUser, db } = open(t, '2027-01-08', '12:00');
  addUser(30, 'salesman_level = 1');
  addUser(31);
  addUser(20, 'referred_by = 30');
  addUser(21, 'referred_by = 31');
  addUser(22);
  addOrder(22, iran('2027-01-01', '12:00'), { price: 99_000 });
  addOrder(20, iran('2027-01-02', '00:00'), { price: 300 });
  addOrder(21, iran('2027-01-06', '12:00'), { price: 900 });
  addOrder(22, iran('2027-01-08', '23:58'), { price: 500 });
  addOrder(22, iran('2027-01-08', '12:00'), { price: 500 });
  const text = weeklyReport(db, '2027-01-08');
  for (const part of ['1405/10/12 تا 1405/10/18', 'درآمد: 2,200 تومان', 'بهترین مشتری: U22، آیدی 22، 1,000 تومان', 'U30، آیدی 30، 300 تومان']) {
    assert.ok(text.includes(part), part);
  }
});

test('reports go to owners only, at 23:59, once, with the weekly one on Friday', async (t) => {
  const { command, db, goTo, reports } = open(t, '2027-01-06', '12:00');
  await command(ADMIN, '/start');
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${ADMIN}`);
  assert.deepEqual(await reports(), []);
  goTo('2027-01-06', '23:58');
  assert.deepEqual(await reports(), []);
  goTo('2027-01-06', '23:59');
  const sent = await reports();
  assert.deepEqual(sent.map((call) => call.chat_id), [OWNER]);
  assert.match(sent[0].text, /روزانه 1405\/10\/16/);
  assert.deepEqual(await reports(), []);

  goTo('2027-01-08', '23:59');
  const titles = (await reports()).map((call) => call.text.split('\n')[0]);
  assert.deepEqual(titles, ['📊 گزارش روزانه 1405/10/17', '📊 گزارش روزانه 1405/10/18', '📈 گزارش هفتگی 1405/10/12 تا 1405/10/18']);
});

test('reports missed while the bot was off are sent later, at most seven', async (t) => {
  const { goTo, reports } = open(t, '2027-01-02', '12:00');
  await reports();
  goTo('2027-01-22', '12:00');
  const titles = (await reports()).map((call) => call.text.split('\n')[0]);
  assert.equal(titles.filter((title) => title.includes('روزانه')).length, 7);
  assert.ok(titles.includes('📊 گزارش روزانه 1405/11/01'));
  assert.equal(titles.filter((title) => title.includes('هفتگی')).length, 2);
});

test('a report is tried again after a network failure', async (t) => {
  const { api, capture, db, goTo, reports } = open(t, '2027-01-05', '12:00');
  await reports();
  goTo('2027-01-05', '23:59');
  await assert.rejects(sendReports(db, { sendMessage: async () => { throw new Error('network down'); } }), /network down/);
  assert.equal((await capture(() => sendReports(db, api))).length, 1);
});

test('the 80% warning follows the last refill, not everything ever added', async (t) => {
  const { db, goTo, warnings } = open(t, '2027-01-05', '08:00');
  const add = (from, count) => addUrls(db, 1, Array.from({ length: count }, (_, i) => `https://x.example/${from + i}`));
  const sell = (count) => { for (let i = 0; i < count; i++) takeUnsoldUrl(db, 1); };
  add(0, 100);
  sell(79);
  assert.deepEqual(await warnings(), []);
  sell(1);
  const [warning] = await warnings();
  assert.equal(warning.chat_id, OWNER);
  assert.match(warning.text, /80%[\s\S]*سرویس معمولی، 10GB: 20 لینک مانده/);

  add(1000, 50);
  goTo('2027-01-05', '12:00');
  sell(55);
  assert.deepEqual(await warnings(), []);
  sell(1);
  assert.match((await warnings())[0].text, /14 لینک مانده/);
});

test('warnings repeat every 60 and 30 minutes and list all plans in one message', async (t) => {
  const { db, goTo, warnings } = open(t, '2027-01-05', '08:00');
  const types = async () => (await warnings()).map((call) => (call.text.includes('80%') ? 'low' : 'empty'));
  for (const plan of [1, 2, 3]) addUrls(db, plan, [1, 2, 3, 4, 5].map((i) => `https://x.example/${plan}-${i}`));
  for (let i = 0; i < 4; i++) takeUnsoldUrl(db, 1);
  for (let i = 0; i < 5; i++) { takeUnsoldUrl(db, 2); takeUnsoldUrl(db, 3); }

  const [, empty] = await warnings();
  assert.ok(empty.text.includes('20GB') && empty.text.includes('30GB') && !empty.text.includes('50GB'));
  goTo('2027-01-05', '08:29');
  assert.deepEqual(await types(), []);
  goTo('2027-01-05', '08:30');
  assert.deepEqual(await types(), ['empty']);
  goTo('2027-01-05', '09:00');
  assert.deepEqual(await types(), ['low', 'empty']);

  db.exec('UPDATE plans SET available = 0 WHERE id IN (1, 2)');
  addUrls(db, 3, ['https://x.example/new']);
  goTo('2027-01-05', '11:00');
  assert.deepEqual(await types(), []);
});

test('each warning is muted on its own until the day ends in Iran', async (t) => {
  const { db, goTo, press, warnings } = open(t, '2027-01-05', '22:00');
  const count = async () => (await warnings()).length;
  addUrls(db, 1, ['https://x.example/1']);
  addUrls(db, 2, [1, 2, 3, 4, 5].map((i) => `https://x.example/2-${i}`));
  takeUnsoldUrl(db, 1);
  for (let i = 0; i < 4; i++) takeUnsoldUrl(db, 2);
  await press(OWNER, 'alerts:mute:empty');
  assert.equal(await count(), 1);
  await press(OWNER, 'alerts:off:low');
  goTo('2027-01-05', '23:30');
  assert.equal(await count(), 0);
  goTo('2027-01-06', '00:31');
  assert.equal(await count(), 2);
});

test('/stats shows revenue to the owner only, and customers get nothing', async (t) => {
  const { addOrder, command, db, press } = open(t, '2027-01-05', '12:00');
  await command(CUSTOMER, '/start');
  await command(ADMIN, '/start');
  db.exec(`UPDATE users SET role = 'admin' WHERE telegram_id = ${ADMIN}`);
  addOrder(CUSTOMER, iran('2027-01-05', '09:00'), { price: 5000 });
  addOrder(CUSTOMER, iran('2027-01-04', '23:00'), { price: 7000 });
  assert.match((await command(OWNER, '/stats'))[0].text, /فروش تحویل‌شده: 1\nدرآمد: 5,000 تومان/);
  assert.doesNotMatch((await command(ADMIN, '/stats'))[0].text, /درآمد/);
  assert.deepEqual(await command(CUSTOMER, '/stats'), []);
  for (const id of [ADMIN, CUSTOMER]) assert.deepEqual(await press(id, 'alerts:mute:low'), []);
});
