import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BotError, GrammyError, HttpError } from 'grammy';
import { createBot, describeError } from '../src/bot/bot.js';
import { openDatabase } from '../src/db/database.js';

const TOKEN = '123456:TEST-token';

test('network errors are logged without the bot token', () => {
  const cause = new Error(`request to https://api.telegram.org/bot${TOKEN}/getMe failed`);
  const described = describeError(new HttpError("Network request for 'getMe' failed!", cause));
  assert.equal(described.type, 'network');
  assert.ok(!JSON.stringify(described).includes(TOKEN));
});

test('Telegram errors are logged without the message payload', () => {
  const response = { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' };
  const described = describeError(new GrammyError('failed', response, 'sendMessage', { text: 'secret-url' }));
  assert.deepEqual(described, {
    type: 'telegram',
    method: 'sendMessage',
    code: 403,
    message: 'Forbidden: bot was blocked by the user',
  });
});

test('a failing handler is logged instead of stopping the bot', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const bot = createBot(TOKEN, openDatabase(':memory:'));
  await bot.errorHandler(new BotError(new Error('boom'), { update: { update_id: 7 } }));
  const entry = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(entry.updateId, 7);
  assert.equal(entry.type, 'internal');
  assert.match(entry.message, /boom/);
});
