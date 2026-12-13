import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FUNCTION_ERROR_MESSAGES,
  cleanMessage,
  isFunctionError,
  normalizeFunctionError
} from '../src/services/functionErrors.js';

const makeError = (code, message, details) => {
  const err = new Error(message ?? code);
  if (code !== undefined) err.code = code;
  if (details !== undefined) err.details = details;
  return err;
};

test('every supported code maps to a friendly message when the message echoes the code', () => {
  for (const [code, expected] of Object.entries(FUNCTION_ERROR_MESSAGES)) {
    if (code === 'unknown') continue;

    for (const rawCode of [code, `functions/${code}`]) {
      const normalized = normalizeFunctionError(makeError(rawCode, code));
      assert.equal(normalized.message, expected, `${rawCode} should map to its friendly message`);
      assert.equal(normalized.code, code);
    }
  }
});

test('strips the functions/ prefix from the code and keeps a useful backend message', () => {
  const normalized = normalizeFunctionError(
    makeError('functions/already-exists', 'A student with roll number S1234 already exists.')
  );

  assert.equal(normalized.code, 'already-exists');
  assert.equal(normalized.message, 'A student with roll number S1234 already exists.');
});

test('strips FirebaseError and functions/<code> prefixes from the message', () => {
  const normalized = normalizeFunctionError(
    makeError('functions/invalid-argument', 'FirebaseError: functions/invalid-argument: Name is required.')
  );

  assert.equal(normalized.message, 'Name is required.');
  assert.equal(normalized.code, 'invalid-argument');
});

test('unknown error codes fall back to the unknown friendly message', () => {
  const normalized = normalizeFunctionError(makeError('functions/something-new', 'functions/something-new'));

  assert.equal(normalized.code, 'something-new');
  assert.equal(normalized.message, FUNCTION_ERROR_MESSAGES.unknown);
});

test('unknown codes still surface a genuine custom message', () => {
  const normalized = normalizeFunctionError(
    makeError('functions/something-new', 'Custom backend detail')
  );

  assert.equal(normalized.code, 'something-new');
  assert.equal(normalized.message, 'Custom backend detail');
});

test('missing code and message produce the unknown fallback', () => {
  const normalized = normalizeFunctionError({});

  assert.equal(normalized.code, 'unknown');
  assert.equal(normalized.message, FUNCTION_ERROR_MESSAGES.unknown);
});

test('preserves the original error and backend details for diagnostics', () => {
  const raw = makeError('functions/failed-precondition', 'Batch is full.', { batchId: 'B1' });
  const normalized = normalizeFunctionError(raw);

  assert.equal(normalized.original, raw);
  assert.equal(normalized.originalCode, 'functions/failed-precondition');
  assert.deepEqual(normalized.details, { batchId: 'B1' });
});

test('does not expose infrastructure or stack details in the user-facing message', () => {
  const raw = makeError(
    'functions/internal',
    'Failed to determine project ID: getaddrinfo ENOTFOUND metadata.google.internal\n    at initializeApp (C:\\app\\admin.js:10:5)'
  );
  const normalized = normalizeFunctionError(raw);

  assert.equal(normalized.message, FUNCTION_ERROR_MESSAGES.internal);
  assert.doesNotMatch(normalized.message, /metadata\.google\.internal|ENOTFOUND|admin\.js/i);
});

test('cleanMessage normalizes whitespace and truncates very long messages', () => {
  assert.equal(cleanMessage('  hello   world  '), 'hello world');
  assert.equal(cleanMessage('x'.repeat(500)).length, 300);
});

test('isFunctionError recognizes prefixed codes and known bare codes', () => {
  assert.equal(isFunctionError(makeError('functions/not-found')), true);
  assert.equal(isFunctionError(makeError('not-found')), true);
  assert.equal(isFunctionError(makeError('firestore/whatever')), false);
  assert.equal(isFunctionError(undefined), false);
});
