export const formatPrice = (toman) => `${toman.toLocaleString('en-US')} تومان`;

export const discountedPrice = (price, percent) => Math.round((price * (100 - percent)) / 100);

export const toLatinDigits = (text) =>
  text
    .replace(/[۰-۹]/g, (digit) => digit.charCodeAt(0) - 0x06f0)
    .replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x0660);

// Accepts Persian digits and thousands separators. Returns null for anything else.
export function parsePrice(text) {
  const digits = toLatinDigits(text).replace(/[,،٬\s]|تومان/g, '');
  return /^[1-9]\d{0,10}$/.test(digits) ? Number(digits) : null;
}
