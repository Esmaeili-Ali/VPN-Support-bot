import { Composer } from 'grammy';

const ONLY_EMOJI = /^(?:\p{RGI_Emoji}|\p{Extended_Pictographic}|\uFE0F|\s)+$/v;

// Answers with a message, because Telegram does not offer 👋 as a reaction.
// Runs last, so emojis sent to support or as an answer to the panel are not waved at.
export function createWave() {
  const wave = new Composer();
  // Telegram turns some emojis, like 🎲, into a dice message.
  wave.on(['message:sticker', 'message:dice'], (ctx) => ctx.reply('👋'));
  wave.hears(ONLY_EMOJI, (ctx) => ctx.reply('👋'));
  return wave;
}
