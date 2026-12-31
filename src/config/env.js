export function loadConfig(env = process.env) {
  const botToken = env.BOT_TOKEN?.trim() ?? '';
  if (!/^\d+:[\w-]+$/.test(botToken)) {
    throw new Error('BOT_TOKEN is missing or malformed. Copy .env.example to .env and set it.');
  }
  const ownerId = Number(env.OWNER_ID);
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
    throw new Error('OWNER_ID is missing or invalid. Set it in .env to your numeric Telegram ID.');
  }
  return { botToken, ownerId };
}
