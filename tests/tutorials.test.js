import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addApp, getApp, listApps, setAppPart, setAppVisible } from '../src/repositories/apps.js';
import { tutorialMessages } from '../src/services/tutorials.js';
import { CUSTOMER, glassButtons, OWNER, setup } from './helpers.js';

const step = (text, entities) => JSON.stringify({ text, entities });
const names = (calls) => glassButtons(calls).map((button) => button.text.replaceAll('\u200F', ''));

test('staff build a tutorial part by part, and customers see it only after it is shown', async () => {
  const { db, message, press } = setup();
  await press(OWNER, 'apps:add:android');
  await message(OWNER, { text: 'Happ' });
  const [app] = listApps(db, 'android');
  assert.equal(app.visible, 0);
  assert.match((await press(OWNER, `apps:visible:${app.id}:1`))[0].text, /حداقل یک بخش/);

  const fill = async (part, content) => {
    await press(OWNER, `apps:part:${app.id}:${part}`);
    return message(OWNER, content);
  };
  assert.match((await fill('download_url', { text: 'not a link' }))[0].text, /لینک درست نیست/);
  await message(OWNER, { text: 'https://happ.example/get' });
  await fill('connect', { text: 'دکمه را بزنید', entities: [{ type: 'bold', offset: 0, length: 4 }] });
  await fill('install', { text: 'نصب کنید' });
  assert.match((await fill('video', { text: 'ویدیو' }))[0].text, /ویدیو نیست/);
  await message(OWNER, { video: { file_id: 'video-1' } });

  assert.match((await press(CUSTOMER, 'tutorial:device:android'))[0].text, /نداریم/);
  assert.match((await press(CUSTOMER, `tutorial:app:${app.id}`))[0].text, /در دسترس نیست/);
  await press(OWNER, `apps:visible:${app.id}:1`);

  assert.deepEqual(names(await message(CUSTOMER, { text: 'آموزش اتصال' })), ['اندروید', 'آیفون و آیپد', 'ویندوز']);
  assert.deepEqual(names(await press(CUSTOMER, 'tutorial:device:android')), ['Happ', 'بازگشت']);
  const [, steps, video] = await press(CUSTOMER, `tutorial:app:${app.id}`);
  assert.equal(steps.text, 'آموزش Happ\n\n1. نصب برنامه\nنصب کنید\n\n2. روشن کردن وی‌پی‌ان\nدکمه را بزنید');
  const marked = steps.entities.map(({ offset, length }) => steps.text.slice(offset, offset + length));
  assert.deepEqual(marked, ['آموزش Happ', '1. نصب برنامه', '2. روشن کردن وی‌پی‌ان', 'دکمه']);
  assert.equal(steps.reply_markup.inline_keyboard[0][0].url, 'https://happ.example/get');
  assert.deepEqual([video.method, video.video], ['sendVideo', 'video-1']);
});

test('parts can be replaced and cleared, and an empty app is hidden again', async () => {
  const { db, message, press } = setup();
  const { id } = addApp(db, 'ios', 'V2Box');
  setAppPart(db, id, 'video', 'old');
  setAppVisible(db, id, 1);
  await press(OWNER, `apps:part:${id}:video`);
  await message(OWNER, { video: { file_id: 'new' } });
  assert.equal(getApp(db, id).video, 'new');
  assert.equal(getApp(db, id).visible, 1);
  await press(OWNER, `apps:clear:${id}:video`);
  assert.deepEqual([getApp(db, id).video, getApp(db, id).visible], [null, 0]);
});

test('apps keep their order, can be moved, and the same name fits two devices', async () => {
  const { db, message, press } = setup();
  for (const name of ['A', 'B', 'C']) addApp(db, 'android', name);
  const order = () => listApps(db, 'android').map((app) => app.name).join('');
  const [, , c] = listApps(db, 'android');
  await press(OWNER, `apps:move:${c.id}:up`);
  assert.equal(order(), 'ACB');
  await press(OWNER, `apps:move:${c.id}:up`);
  await press(OWNER, `apps:move:${c.id}:up`);
  assert.equal(order(), 'CAB');
  await press(OWNER, `apps:move:${c.id}:down`);
  assert.equal(order(), 'ACB');

  await press(OWNER, 'apps:add:android');
  assert.match((await message(OWNER, { text: 'A' }))[0].text, /قبلا ثبت شده/);
  await press(OWNER, 'apps:add:windows');
  await message(OWNER, { text: 'A' });
  assert.equal(listApps(db, 'windows').length, 1);
});

test('deleting an app asks first', async () => {
  const { db, press } = setup();
  const { id } = addApp(db, 'ios', 'V2Box');
  const question = await press(OWNER, `apps:delete:${id}`);
  assert.ok(getApp(db, id));
  await press(OWNER, glassButtons(question)[0].callback_data);
  assert.equal(getApp(db, id), undefined);
  assert.match((await press(OWNER, `apps:app:${id}`))[0].text, /دیگر وجود ندارد/);
});

test('a tutorial that is too long for one message is split between steps', () => {
  const long = 'ب'.repeat(3000);
  const messages = tutorialMessages({ name: 'X', install: step(long), import_steps: step('کوتاه'), ping: step(long) });
  assert.equal(messages.length, 2);
  assert.ok(messages.every(({ text }) => text.length <= 4096));
  assert.ok(messages[1].text.startsWith('3. تست پینگ سرورها\n'));
  assert.equal(messages[1].entities[0].offset, 0);
  const full = 'ب'.repeat(3900);
  const all = tutorialMessages({ name: 'X'.repeat(40), install: step(full), import_steps: step(full), ping: step(full), connect: step(full) });
  assert.ok(all.every(({ text }) => text.length <= 4096));
});

test('customers cannot manage tutorials', async () => {
  const { db, message, press } = setup();
  const { id } = addApp(db, 'ios', 'V2Box');
  for (const data of ['apps:devices', 'apps:add:ios', `apps:part:${id}:install`, `apps:delete:${id}:yes`, `apps:preview:${id}`]) {
    assert.deepEqual(await press(CUSTOMER, data), []);
  }
  await message(CUSTOMER, { text: 'x' });
  assert.equal(listApps(db, 'ios').length, 1);
});
