import { InlineKeyboard } from 'grammy';
import { logError } from '../bot/bot.js';
import { countQualifiedReferrals, findUser, listInviters, listOwners, proposeLevel } from '../repositories/users.js';

export const userLabel = (user) =>
  `${user.first_name ?? user.telegram_id}${user.username ? ` (@${user.username})` : ''}`;

export const reachedLevel = (levels, invites) => levels.filter((level) => invites >= level.invites).length;

export async function sendPromotion(db, api, chatId, userId) {
  const user = findUser(db, userId);
  const level = user.pending_level;
  await api.sendMessage(
    chatId,
    `کاربر ${userLabel(user)} به سطح ${level} فروشندگی رسیده است.\nآیدی: ${userId}\n` +
      `دعوت‌های موفق: ${countQualifiedReferrals(db, userId)}\nسطح فعلی: ${user.salesman_level || 'ندارد'}\n\nارتقا داده شود؟`,
    {
      reply_markup: new InlineKeyboard()
        .text('تایید', `team:promote:${userId}:${level}`)
        .success()
        .text('رد', `team:decline:${userId}:${level}`)
        .danger(),
    },
  );
}

// Each level is proposed once per user. A declined or removed level is not proposed again.
export async function proposePromotions(db, api, levels) {
  for (const { id, invites } of listInviters(db)) {
    if (!proposeLevel(db, id, reachedLevel(levels, invites))) continue;
    for (const { telegram_id: ownerId } of listOwners(db)) {
      await sendPromotion(db, api, ownerId, id).catch((error) => logError(error, { job: 'promotions', user: id }));
    }
  }
}
