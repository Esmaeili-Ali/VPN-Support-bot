import { toLatinDigits } from './money.js';

// Returns the 16 digits, or null. The checksum (Luhn) catches a mistyped digit.
export function parseCardNumber(text) {
  const number = toLatinDigits(text).replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(number)) return null;
  const sum = [...number].reduce((total, digit, index) => {
    const value = index % 2 ? Number(digit) : digit * 2;
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0 ? number : null;
}

// The left-to-right mark keeps the four groups in order inside Persian text.
export const formatCardNumber = (number) => `\u200E${number.match(/.{4}/g).join(' ')}`;
