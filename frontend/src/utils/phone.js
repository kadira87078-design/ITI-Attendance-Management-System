// Client-side mirror of the backend canonical phone policy
// (backend/server/src/handlers.js normalizePhoneNumber): strictly exactly
// 10 digits — no spaces, separators, country code or other characters.
// This is only a UX pre-check — the server re-validates authoritatively
// and enforces global uniqueness.
export const PHONE_REQUIRED_MESSAGE =
  'Incorrect mobile number. Enter a valid 10-digit mobile number.';
export const PHONE_INVALID_MESSAGE =
  'Incorrect mobile number. Enter a valid 10-digit mobile number.';

export const phoneDigits = (value) => String(value || '').replace(/\D/g, '');

export const isValidPhoneInput = (value) => /^\d{10}$/.test(String(value || '').trim());
