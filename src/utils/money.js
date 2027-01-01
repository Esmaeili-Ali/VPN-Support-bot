export const formatPrice = (toman) => `${toman.toLocaleString('en-US')} تومان`;

// Accepts Persian digits and thousands separators. Returns null for anything else.
export function parsePrice(text) {
  const digits = text
    .replace(/[۰-۹]/g, (digit) => digit.charCodeAt(0) - 0x06f0)
    .replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x0660)
    .replace(/[,،٬\s]|تومان/g, '');
  return /^[1-9]\d{0,10}$/.test(digits) ? Number(digits) : null;
}
