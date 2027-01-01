import { createBot, logError } from './bot/bot.js';
import { loadConfig } from './config/env.js';
import { openDatabase } from './db/database.js';
import { expireOrders } from './jobs/expire-orders.js';
import { makeOwner } from './repositories/users.js';
import { announceMissedReceipts, deliverDueOrders } from './services/receipts.js';

const { botToken, ownerId } = loadConfig();
const db = openDatabase('data/bot.db');
makeOwner(db, ownerId);
const bot = createBot(botToken, db);

// Uncaught, a failed stop() would print the request URL, which contains the bot token.
// Exit explicitly: grammY keeps retrying its first connection even after stop().
const stop = () => bot.stop().catch((error) => {
  logError(error);
  process.exit(1);
});
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

// All due times are stored in the database, so nothing is missed while the bot is off.
setInterval(() => {
  for (const job of [expireOrders, announceMissedReceipts, deliverDueOrders]) job(db, bot.api).catch(logError);
}, 30_000).unref();

console.log('Connecting to Telegram...');
await bot.start({ onStart: ({ username }) => console.log(`Bot @${username} is running`) });
