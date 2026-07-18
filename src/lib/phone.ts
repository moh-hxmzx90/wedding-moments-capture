// Normalize a user-entered mobile number into an E.164-ish string.
// - Strips spaces, dashes, parentheses, dots.
// - Preserves a leading "+" for international input.
// - Converts "00<cc>..." international prefix to "+<cc>...".
// - Adds a default country code (India, +91) when the input is a bare
//   national number, so returning guests match regardless of how they
//   typed it the first time.
const DEFAULT_COUNTRY_CODE = "91"; // India

export function normalizeMobile(input: string): string {
  if (!input) return "";
  // Keep digits and a single leading '+'
  let s = input.trim().replace(/[\s\-().]/g, "");
  const hasPlus = s.startsWith("+");
  s = s.replace(/[^\d]/g, "");
  if (!s) return "";

  // 00<cc>... => +<cc>...
  if (!hasPlus && s.startsWith("00")) {
    s = s.slice(2);
    return "+" + s;
  }
  if (hasPlus) return "+" + s;

  // Bare national number: strip a leading trunk 0 and prepend default CC.
  if (s.startsWith("0")) s = s.replace(/^0+/, "");

  // If it already begins with the default country code and is long enough,
  // assume it's an international number missing the '+'.
  if (s.startsWith(DEFAULT_COUNTRY_CODE) && s.length >= DEFAULT_COUNTRY_CODE.length + 8) {
    return "+" + s;
  }
  return "+" + DEFAULT_COUNTRY_CODE + s;
}

// Basic sanity check for E.164: '+' followed by 8–15 digits.
export function isValidE164(s: string): boolean {
  return /^\+\d{8,15}$/.test(s);
}