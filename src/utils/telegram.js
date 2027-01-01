// Put before labels that may start with a Latin name, so they still read right-to-left.
export const RLM = '\u200F';

export const isUrl = (text) => /^https?:\/\/\S+$/i.test(text) && URL.canParse(text);

// Names of services, plans, apps and card holders: one line, up to 40 characters. Returns null otherwise.
export function parseName(text) {
  const name = text.trim();
  return /^.{1,40}$/.test(name) ? name : null;
}

export const userLabel = (user) =>
  `${user.first_name ?? user.telegram_id}${user.username ? ` (@${user.username})` : ''}`;

// A button pressed while the bot was off is too old to answer, but its action must still run.
export const answer = (ctx, options) =>
  ctx.answerCallbackQuery(options).catch((error) => {
    if (!error.description?.includes('query is too old')) throw error;
  });

export async function send(ctx, text, keyboard) {
  if (ctx.callbackQuery) await answer(ctx);
  await ctx.reply(text, { reply_markup: keyboard });
}

// Replaces the message whose glass button was pressed.
export async function edit(ctx, text, keyboard, entities) {
  await answer(ctx);
  await ctx.editMessageText(text, { reply_markup: keyboard, entities }).catch((error) => {
    // Pressing the same button twice gives the same screen, which Telegram reports as an error.
    if (!error.description?.includes('message is not modified')) throw error;
  });
}

// Makes part of a message copy on tap, and stops Telegram from opening a URL for a preview.
export const codeEntity = (text, part) => ({ type: 'code', offset: text.lastIndexOf(part), length: part.length });

export const alert = (ctx, text) => answer(ctx, { text, show_alert: true });
