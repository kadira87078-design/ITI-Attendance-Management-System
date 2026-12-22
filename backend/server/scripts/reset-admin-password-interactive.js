const admin = require('firebase-admin');
admin.initializeApp({
  credential: admin.credential.applicationDefault(),
  projectId: 'iti-attendance-system-dd901'
});
const auth = admin.auth();

async function updatePassword(newPassword) {
  const uid = 'T23gEp8ex5UT8wHvYEbmpdcRzYe2';
  await auth.updateUser(uid, { password: newPassword });
  console.log('Password updated successfully');
  
  // Verify account still exists
  const user = await auth.getUser(uid);
  console.log('Account verified:', user.email);
}

// Read password from stdin (no echo)
let password = '';
process.stdin.setEncoding('utf8');
process.stdin.on('readable', () => {
  const chunk = process.stdin.read();
  if (chunk !== null) password += chunk;
});

process.stdin.on('end', () => {
  // Trim trailing newline
  const pwd = password.trim();
  if (!pwd) {
    console.error('Error: No password provided via stdin');
    process.exit(1);
  }
  updatePassword(pwd).catch(e => {
    console.error('Failed:', e.message);
    process.exit(1);
  });
});