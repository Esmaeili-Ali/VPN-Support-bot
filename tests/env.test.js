import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config/env.js';

test('loadConfig returns the trimmed bot token and the owner ID', () => {
  assert.deepEqual(loadConfig({ BOT_TOKEN: ' 123456:TEST-token_1 ', OWNER_ID: '42', SALESMAN_LEVELS: '1:5, 2:6,3:7' }), {
    botToken: '123456:TEST-token_1',
    ownerId: 42,
    salesmanLevels: [
      { invites: 1, discount: 5 },
      { invites: 2, discount: 6 },
      { invites: 3, discount: 7 },
    ],
  });
});

test('loadConfig rejects missing or invalid salesman levels', () => {
  for (const SALESMAN_LEVELS of [undefined, '', '1:5,2:6', '1:5,2:6,3:7,4:8', '2:5,1:6,3:7', '0:5,1:6,2:7', '1:5,2:6,3:100', 'a:b,c:d,e:f']) {
    assert.throws(
      () => loadConfig({ BOT_TOKEN: '123456:TEST-token', OWNER_ID: '42', SALESMAN_LEVELS }),
      /SALESMAN_LEVELS is missing or invalid/,
    );
  }
});

test('loadConfig rejects a missing or invalid owner ID', () => {
  for (const OWNER_ID of [undefined, '', '0', '-5', '1.5', '@name']) {
    assert.throws(() => loadConfig({ BOT_TOKEN: '123456:TEST-token', OWNER_ID }), /OWNER_ID is missing or invalid/);
  }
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
