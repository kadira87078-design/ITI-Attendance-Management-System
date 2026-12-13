import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../firebase/client';
import { BACKEND_API_URL } from '../firebase/config';
import {
  FUNCTION_ERROR_MESSAGES,
  cleanMessage,
  isFunctionError,
  normalizeFunctionError
} from './functionErrors';

const HTTP_STATUS_TO_CODE = {
  400: 'invalid-argument',
  401: 'unauthenticated',
  403: 'permission-denied',
  404: 'not-found',
  409: 'already-exists',
  412: 'failed-precondition',
  429: 'resource-exhausted',
  500: 'internal',
  503: 'unavailable',
  504: 'deadline-exceeded'
};

const toFunctionCode = (raw) => {
  const core = String(raw || '')
    .toLowerCase()
    .replace(/^functions\//, '')
    .replace(/_/g, '-');
  return `functions/${core || 'unknown'}`;
};

// Retained privileged/audited operations keep this exact service contract
// (name + data -> result data, normalized errors with .code). Transport:
//  - BACKEND_API_URL set (production/Spark hybrid): external trusted
//    backend via fetch, callable-envelope compatible ({data} -> {result}).
//  - otherwise: Firebase httpsCallable (emulator development).
export const callFunction = async (name, data = {}) => {
  if (BACKEND_API_URL) {
    const base = BACKEND_API_URL.replace(/\/+$/, '');
    let response;
    try {
      const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      response = await fetch(`${base}/call/${name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ data })
      });
    } catch (err) {
      throw normalizeFunctionError({
        code: 'functions/unavailable',
        message: 'unavailable'
      });
    }
    const body = await response.json().catch(() => null);
    if (body && 'result' in body) return body.result;
    const rawCode =
      body?.error?.code ||
      body?.error?.status ||
      HTTP_STATUS_TO_CODE[response.status] ||
      'unknown';
    throw normalizeFunctionError({
      code: toFunctionCode(rawCode),
      message: body?.error?.message || `Request failed (${response.status})`
    });
  }

  try {
    const callable = httpsCallable(functions, name);
    const result = await callable(data);
    return result.data;
  } catch (err) {
    throw normalizeFunctionError(err);
  }
};

export const normalizeError = (err, fallback = 'Something went wrong. Please try again.') => {
  if (!err) return new Error(fallback);

  if (isFunctionError(err)) {
    return normalizeFunctionError(err);
  }

  const code = typeof err.code === 'string' ? err.code : '';
  if (code === 'permission-denied') {
    return new Error(FUNCTION_ERROR_MESSAGES['permission-denied']);
  }
  if (code === 'unavailable') {
    return new Error(FUNCTION_ERROR_MESSAGES.unavailable);
  }

  const message = cleanMessage(err.message);
  if (message) {
    const normalized = new Error(message);
    if (code) normalized.code = code;
    normalized.original = err;
    return normalized;
  }

  const normalized = new Error(fallback);
  if (code) normalized.code = code;
  normalized.original = err;
  return normalized;
};

export const fromBackendStatus = (status) => {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
      return 'Active';
    case 'INACTIVE':
      return 'Inactive';
    case 'SUSPENDED':
      return 'Suspended';
    default:
      return status || '—';
  }
};

export const toBackendStatus = (status) => {
  switch (String(status || '').trim().toUpperCase()) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'INACTIVE':
    case 'INACTIVE ':
      return 'INACTIVE';
    case 'SUSPENDED':
      return 'SUSPENDED';
    default:
      return status;
  }
};

export const fromAttendanceStatus = (status) => {
  switch (String(status || '').toUpperCase()) {
    case 'PRESENT':
      return 'Present';
    case 'ABSENT':
      return 'Absent';
    case 'LATE':
      return 'Late';
    default:
      return status || 'No record';
  }
};
