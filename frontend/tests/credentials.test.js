import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildCredentialText } from '../src/utils/credentials.js';

describe('buildCredentialText', () => {
  it('formats all credential fields in a copy-friendly block', () => {
    assert.equal(
      buildCredentialText({
        name: 'Alice Student',
        email: 'alice@iti.edu',
        username: 'alice',
        password: 'Sup3rSecret!'
      }),
      [
        'Name: Alice Student',
        'Email: alice@iti.edu',
        'Username: alice',
        'Password: Sup3rSecret!'
      ].join('\n')
    );
  });

  it('tolerates missing optional fields without throwing', () => {
    assert.equal(
      buildCredentialText(),
      ['Name: ', 'Email: ', 'Username: ', 'Password: '].join('\n')
    );
  });
});
