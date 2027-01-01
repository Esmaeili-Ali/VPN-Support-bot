import { toLatinDigits } from './money.js';

const IRAN_OFFSET = 3.5 * 60 * 60 * 1000;

const persianCalendar = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Reads '1405/10/20 23:59' as Iran time. Returns an ISO date in UTC, or undefined if it is not a real date.
export function parsePersianDateTime(text) {
  const match = toLatinDigits(text).trim().match(/^(1[34]\d\d)[/-](\d{1,2})[/-](\d{1,2})\s+([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return undefined;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);

  // The Persian year starts around 21 March. Guess the day, then look for the exact one close to it.
  const dayOfYear = (month <= 7 ? (month - 1) * 31 : 186 + (month - 7) * 30) + day;
  const guess = Date.UTC(year + 621, 2, 20 + dayOfYear, hour, minute) - IRAN_OFFSET;
  const wanted = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
  for (const shift of [0, -1, 1, -2, 2]) {
    const date = new Date(guess + shift * 24 * 60 * 60 * 1000).toISOString();
    if (iranTime(date).persianDate === wanted) return date;
  }
  return undefined;
}

// Iran is fixed at UTC+03:30. Returns { date: '2027-01-01', persianDate: '1405/10/11', time: '18:45' }.
export function iranTime(date) {
  const local = new Date(new Date(date).getTime() + IRAN_OFFSET);
  const iso = local.toISOString();
  const { year, month, day } = Object.fromEntries(
    persianCalendar.formatToParts(local).map(({ type, value }) => [type, value]),
  );
  return { date: iso.slice(0, 10), persianDate: `${year}/${month}/${day}`, time: iso.slice(11, 16) };
}
