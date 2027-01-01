import { InlineKeyboard } from 'grammy';

const MAX_MESSAGE = 4096; // Telegram's limit
export const MAX_PART = 3900; // leaves room for the headings

export const DEVICES = { android: 'اندروید', ios: 'آیفون و آیپد', windows: 'ویندوز' };

// The keys are column names in the apps table.
export const PARTS = {
  download_url: 'لینک دانلود',
  install: 'نصب برنامه',
  import_steps: 'اضافه کردن لینک اشتراک',
  ping: 'تست پینگ سرورها',
  connect: 'روشن کردن وی‌پی‌ان',
  video: 'ویدیوی آموزش',
};
const STEPS = ['install', 'import_steps', 'ping', 'connect'];

// Joins the steps into as few messages as Telegram's length limit allows, and keeps their formatting.
export function tutorialMessages(app) {
  const title = `آموزش ${app.name}`;
  const messages = [{ text: title, entities: [{ type: 'bold', offset: 0, length: title.length }] }];

  STEPS.filter((step) => app[step]).forEach((step, index) => {
    const { text, entities = [] } = JSON.parse(app[step]);
    const heading = `${index + 1}. ${PARTS[step]}`;
    if (messages.at(-1).text.length + heading.length + text.length + 3 > MAX_MESSAGE) messages.push({ text: '', entities: [] });

    const message = messages.at(-1);
    if (message.text) message.text += '\n\n';
    message.entities.push({ type: 'bold', offset: message.text.length, length: heading.length });
    message.text += `${heading}\n`;
    message.entities.push(...entities.map((entity) => ({ ...entity, offset: entity.offset + message.text.length })));
    message.text += text;
  });
  return messages;
}

export async function sendTutorial(api, chatId, app) {
  const messages = tutorialMessages(app);
  for (const [index, { text, entities }] of messages.entries()) {
    const withButton = app.download_url && index === messages.length - 1;
    await api.sendMessage(chatId, text, {
      entities,
      link_preview_options: { is_disabled: true },
      reply_markup: withButton ? new InlineKeyboard().url(`دانلود ${app.name}`, app.download_url) : undefined,
    });
  }
  if (app.video) await api.sendVideo(chatId, app.video);
}
