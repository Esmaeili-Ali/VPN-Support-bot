import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config/env.js';

test('loadConfig returns the trimmed bot token', () => {
  assert.deepEqual(loadConfig({ BOT_TOKEN: ' 123456:TEST-token_1 ' }), { botToken: '123456:TEST-token_1' });
});

test('loadConfig rejects a missing or malformed token without printing it', () => {
  for (const BOT_TOKEN of [undefined, '', '   ', 'not-a-token', '123456:has space']) {
    assert.throws(() => loadConfig({ BOT_TOKEN }), (error) => {
      assert.match(error.message, /BOT_TOKEN is missing or malformed/);
      if (BOT_TOKEN?.trim()) assert.ok(!error.message.includes(BOT_TOKEN));
      return true;
    });
  }
});
