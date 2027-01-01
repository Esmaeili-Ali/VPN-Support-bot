// "invites:discount" three times, lowest level first. The real numbers are private, so they stay in .env.
function parseLevels(text = '') {
  const levels = text.split(',').map((part) => {
    const [, invites, discount] = part.trim().match(/^(\d+):(\d+)$/) ?? [];
    return { invites: Number(invites), discount: Number(discount) };
  });
  const valid = levels.every(
    ({ invites, discount }, index) => invites > (levels[index - 1]?.invites ?? 0) && discount > 0 && discount < 100,
  );
  if (levels.length !== 3 || !valid) {
    throw new Error('SALESMAN_LEVELS is missing or invalid. Set it in .env like 1:1,2:2,3:3 (invites:discount percent).');
  }
  return levels;
}

export function loadConfig(env = process.env) {
  const botToken = env.BOT_TOKEN?.trim() ?? '';
  if (!/^\d+:[\w-]+$/.test(botToken)) {
    throw new Error('BOT_TOKEN is missing or malformed. Copy .env.example to .env and set it.');
  }
  const ownerId = Number(env.OWNER_ID);
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
    throw new Error('OWNER_ID is missing or invalid. Set it in .env to your numeric Telegram ID.');
  }
  return { botToken, ownerId, salesmanLevels: parseLevels(env.SALESMAN_LEVELS) };
}
