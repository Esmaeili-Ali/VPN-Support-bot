import { Bot, GrammyError, HttpError } from 'grammy';

// Never log these error objects whole: HttpError wraps a request URL that contains
// the bot token, and GrammyError carries the message payload.
export function describeError(error) {
  if (error instanceof GrammyError) {
    return { type: 'telegram', method: error.method, code: error.error_code, message: error.description };
  }
  if (error instanceof HttpError) {
    return { type: 'network', message: error.message };
  }
  return { type: 'internal', message: error?.stack ?? String(error) };
}

export function logError(error, details = {}) {
  console.error(JSON.stringify({ level: 'error', ...details, ...describeError(error) }));
}

export function createBot(token) {
  const bot = new Bot(token);
  bot.catch(({ error, ctx }) => logError(error, { updateId: ctx.update.update_id }));
  return bot;
}
