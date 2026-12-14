/**
 * Formats the one-time student login credentials that the Principal copies
 * from the creation confirmation dialog.
 *
 * This is a pure formatter: the password is passed in from transient
 * component state and is never persisted by this module.
 */
export const buildCredentialText = ({ name, email, username, password } = {}) =>
  [
    `Name: ${name || ''}`,
    `Email: ${email || ''}`,
    `Username: ${username || ''}`,
    `Password: ${password || ''}`
  ].join('\n');
