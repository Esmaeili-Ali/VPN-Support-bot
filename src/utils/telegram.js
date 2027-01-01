// Put before labels that may start with a Latin name, so they still read right-to-left.
export const RLM = '\u200F';

export async function send(ctx, text, keyboard) {
  if (ctx.callbackQuery) await ctx.answerCallbackQuery();
  await ctx.reply(text, { reply_markup: keyboard });
}

// Replaces the message whose glass button was pressed.
export async function edit(ctx, text, keyboard) {
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(text, { reply_markup: keyboard }).catch((error) => {
    // Pressing the same button twice gives the same screen, which Telegram reports as an error.
    if (!error.description?.includes('message is not modified')) throw error;
  });
}

export const alert = (ctx, text) => ctx.answerCallbackQuery({ text, show_alert: true });
