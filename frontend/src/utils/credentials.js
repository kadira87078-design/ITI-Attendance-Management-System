/**
 * Formats the one-time student login credentials that the Principal copies
 * from the creation confirmation dialog.
 *
 * This is a pure formatter: the password is passed in from transient
 * component state and is never persisted by this module.
 */
export const buildCredentialText = ({ name, email, loginId, password } = {}) =>
  [
    `Name: ${name || ''}`,
    `Email: ${email || ''}`,
    `Login ID: ${loginId || ''}`,
    `Password: ${password || ''}`
  ].join('\n');
