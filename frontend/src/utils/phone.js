// Client-side mirror of the backend canonical phone policy
// (backend/server/src/handlers.js normalizePhoneNumber): optional leading
// +, digits plus spaces/hyphens/dots/parentheses, 7-15 digits once stripped.
// This is only a UX pre-check — the server re-validates, normalizes and
// enforces global uniqueness authoritatively.
export const PHONE_REQUIRED_MESSAGE =
  'Phone number is required. Enter a valid phone number (7-15 digits).';
export const PHONE_INVALID_MESSAGE =
  'Enter a valid phone number (7-15 digits; spaces, hyphens, dots and parentheses are allowed).';

export const phoneDigits = (value) => String(value || '').replace(/\D/g, '');

export const isValidPhoneInput = (value) => {
  const raw = String(value || '').trim();
  if (!raw || !/^\+?[0-9\s().-]+$/.test(raw)) return false;
  const digits = phoneDigits(raw);
  return digits.length >= 7 && digits.length <= 15;
};
