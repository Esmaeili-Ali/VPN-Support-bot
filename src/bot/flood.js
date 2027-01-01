import { audit } from '../repositories/audit.js';
import { addFloodWarning, setBanned } from '../repositories/customers.js';
import { canSendReceipt } from '../repositories/orders.js';

const WINDOW = 10_000;
const MAX_ACTIONS = 10;
const BLOCK_TIME = 60_000;
const GRACE_TIME = 60_000;
export const MAX_WARNINGS = 3;

// Returns a function that says what to do with an update: 'ok', 'ignore', 'warn' or 'ban'.
export function createFloodGuard(db, api) {
  const users = new Map();

  // After a start or a lost connection, old button presses arrive together and carry no time.
  // Counting them would ban people who only pressed again because the bot was off.
  let graceUntil = Date.now() + GRACE_TIME;
  api.config.use(async (prev, method, payload, signal) => {
    if (method !== 'getUpdates') return prev(method, payload, signal);
    try {
      return await prev(method, payload, signal);
    } catch (error) {
      graceUntil = Date.now() + GRACE_TIME;
      throw error;
    }
  });

  function isFlood(state, { message }) {
    if (message?.media_group_id && message.media_group_id === state.album) return false; // an album counts once
    state.album = message?.media_group_id;
    if (!message && Date.now() < graceUntil) return false;

    const time = message ? message.date * 1000 : Date.now();
    state.times = [...state.times.filter((other) => Math.abs(time - other) < WINDOW), time];
    return state.times.length > MAX_ACTIONS;
  }

  return function check(ctx) {
    if (ctx.user.role !== 'customer') return 'ok';
    // A payment receipt must never get lost.
    if (ctx.message?.photo && canSendReceipt(db, ctx.from.id, new Date(ctx.message.date * 1000))) return 'ok';

    const state = users.get(ctx.from.id) ?? { times: [], blockedUntil: 0 };
    users.set(ctx.from.id, state);
    if (Date.now() < state.blockedUntil) return 'ignore';
    if (!isFlood(state, ctx)) return 'ok';

    state.times = [];
    state.blockedUntil = Date.now() + BLOCK_TIME;
    if (ctx.user.banned) return 'ignore';

    ctx.user.flood_warnings = addFloodWarning(db, ctx.from.id);
    if (ctx.user.flood_warnings < MAX_WARNINGS) return 'warn';
    setBanned(db, ctx.from.id, true);
    audit(db, ctx.from.id, 'auto_banned', `user:${ctx.from.id}`, '0', '1');
    return 'ban';
  };
}
