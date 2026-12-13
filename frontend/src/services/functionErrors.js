/**
 * Pure Firebase Functions error normalization.
 *
 * Kept free of Firebase imports so it can be unit tested with Node's built-in
 * test runner (no extra dependencies).
 */

export const FUNCTION_ERROR_MESSAGES = {
  unauthenticated: 'Your session has expired. Please sign in again.',
  'permission-denied': 'You do not have permission to perform this action.',
  'not-found': 'The requested record was not found.',
  'already-exists': 'That record already exists.',
  'invalid-argument': 'The submitted data is not valid.',
  'failed-precondition': 'The backend rejected this operation. Refresh and try again.',
  'resource-exhausted': 'Too many requests. Please try again in a moment.',
  internal: 'The backend could not complete the request. Please try again.',
  unavailable: 'Cannot reach the backend right now. Check your connection and try again.',
  'deadline-exceeded': 'The request took too long. Please try again.',
  aborted: 'The request was interrupted. Please try again.',
  cancelled: 'The request was cancelled.',
  'out-of-range': 'The submitted value is out of the allowed range.',
  unimplemented: 'This operation is not available yet.',
  unknown: 'The backend returned an unknown error. Please try again.'
};

const SENSITIVE_PATTERNS = [
  // Stack frames only (a newline followed by "at fn (file:line:col)").
  /\n\s*at\s+[^\n]+/g,
  // Local Admin SDK credential/project discovery failures
  /metadata\.google\.internal/gi,
  /getaddrinfo[^\s]*/gi,
  /ENOTFOUND/gi,
  /ECONNREFUSED/gi,
  /service[_-]?account[^\s,;]*/gi,
  /projects\/[\w-]+\/serviceAccounts[^\s,;]*/gi
];

/** Removes transport prefixes, stack frames and infrastructure details. */
export const cleanMessage = (message) => {
  let cleaned = String(message ?? '')
    .replace(/^FirebaseError:\s*/i, '')
    .replace(/^functions\/[a-z-]+:\s*/i, '');

  let removedSensitive = false;
  for (const pattern of SENSITIVE_PATTERNS) {
    const before = cleaned;
    cleaned = cleaned.replace(pattern, ' ');
    if (cleaned !== before) removedSensitive = true;
  }

  // If the only remaining text was infrastructure noise, prefer the caller's
  // friendly fallback rather than surfacing a partial internal message.
  if (removedSensitive) {
    return '';
  }

  return cleaned.replace(/\s+/g, ' ').trim().slice(0, 300);
};

const isCodeEcho = (message, code, rawCode) => {
  if (!message) return true;
  const normalized = message.trim().toLowerCase();
  return (
    normalized === String(code || '').toLowerCase() ||
    normalized === String(rawCode || '').toLowerCase() ||
    normalized === 'internal' ||
    normalized === 'unknown'
  );
};

/**
 * Normalizes an error thrown by a Firebase callable (`httpsCallable`).
 *
 * The returned Error always has:
 *   - `code`: the transport prefix (`functions/`) removed, or `unknown`
 *   - `original`: the raw error, for logging/debugging
 *   - `details`: backend error details when present
 */
export const normalizeFunctionError = (err) => {
  const rawCode = typeof err?.code === 'string' ? err.code : '';
  const code = rawCode.replace(/^functions\//, '');
  const sanitized = cleanMessage(err?.message);
  const friendlyMessage =
    (isCodeEcho(sanitized, code, rawCode) ? '' : sanitized) ||
    FUNCTION_ERROR_MESSAGES[code] ||
    FUNCTION_ERROR_MESSAGES.unknown;

  const friendly = new Error(friendlyMessage);
  friendly.code = code || 'unknown';
  friendly.originalCode = rawCode || null;
  friendly.original = err;
  if (err && typeof err === 'object' && 'details' in err) {
    friendly.details = err.details;
  }
  return friendly;
};

/** True when an error originates from a Firebase Functions call. */
export const isFunctionError = (err) => {
  const code = typeof err?.code === 'string' ? err.code : '';
  return code.startsWith('functions/') || Boolean(FUNCTION_ERROR_MESSAGES[code]);
};
