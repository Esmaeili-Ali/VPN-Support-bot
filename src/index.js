import { createBot, logError } from './bot/bot.js';
import { loadConfig } from './config/env.js';
import { openDatabase } from './db/database.js';

const { botToken } = loadConfig();
openDatabase('data/bot.db');
const bot = createBot(botToken);

// Uncaught, a failed stop() would print the request URL, which contains the bot token.
// Exit explicitly: grammY keeps retrying its first connection even after stop().
const stop = () => bot.stop().catch((error) => {
  logError(error);
  process.exit(1);
});
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

console.log('Connecting to Telegram...');
await bot.start({ onStart: ({ username }) => console.log(`Bot @${username} is running`) });
