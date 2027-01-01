import { createBot, logError } from './bot/bot.js';
import { loadConfig } from './config/env.js';
import { openDatabase } from './db/database.js';
import { expireOrders } from './jobs/expire-orders.js';
import { makeOwner } from './repositories/users.js';
import { backupDaily } from './services/backup.js';
import { pauseBroadcasts, runBroadcasts } from './services/broadcasts.js';
import { proposePromotions } from './services/promotions.js';
import { announceMissedReceipts, deliverDueOrders } from './services/receipts.js';
import { sendReports } from './services/reports.js';
import { warnStock } from './services/stock-alerts.js';
import { releaseIdle, remindStaff } from './services/support.js';

const { botToken, ownerId, salesmanLevels } = loadConfig();
const db = openDatabase('data/bot.db');
makeOwner(db, ownerId);
const bot = createBot(botToken, db, salesmanLevels);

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
  const jobs = [
    expireOrders,
    announceMissedReceipts,
    deliverDueOrders,
    proposePromotions,
    releaseIdle,
    remindStaff,
    sendReports,
    warnStock,
    backupDaily,
    runBroadcasts,
  ];
  for (const job of jobs) {
    job(db, bot.api, salesmanLevels).catch(logError);
  }
}, 30_000).unref();

console.log('Connecting to Telegram...');
await bot.start({ onStart: ({ username }) => console.log(`Bot @${username} is running`) });
pauseBroadcasts();
