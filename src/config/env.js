export function loadConfig(env = process.env) {
  const botToken = env.BOT_TOKEN?.trim() ?? '';
  if (!/^\d+:[\w-]+$/.test(botToken)) {
    throw new Error('BOT_TOKEN is missing or malformed. Copy .env.example to .env and set it.');
  }
  return { botToken };
}
