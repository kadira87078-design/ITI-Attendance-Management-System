const admin = require('firebase-admin');
admin.initializeApp({
  credential: admin.credential.applicationDefault(),
  projectId: 'iti-attendance-system-dd901'
});
const auth = admin.auth();

const https = require('https');

async function test() {
  const uid = 'T23gEp8ex5UT8wHvYEbmpdcRzYe2';
  const testPassword = 'TestPass123!@#' + Date.now();
  
  // Set password
  console.log('Setting password:', testPassword);
  await auth.updateUser(uid, { password: testPassword });
  console.log('Update completed');
  
  // Wait
  await new Promise(r => setTimeout(r, 2000));
  
  // Test authentication via REST API with correct API key
  const apiKey = 'AIzaSyBiLbRQLIcEtyWGhxx_mMcFO5YZO2z8itI';
  
  const data = JSON.stringify({
    email: 'admin@iti-attendance.edu',
    password: testPassword,
    returnSecureToken: true
  });
  
  const options = {
    hostname: 'identitytoolkit.googleapis.com',
    path: '/v1/accounts:signInWithPassword?key=' + apiKey,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(data)
    }
  };
  
  console.log('Testing authentication via REST with API key...');
  
  const req = https.request(options, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      console.log('REST Status:', res.statusCode);
      try {
        const parsed = JSON.parse(data);
        if (parsed.idToken) {
          console.log('✅ AUTHENTICATION SUCCESS!');
          console.log('localId:', parsed.localId);
          console.log('email:', parsed.email);
        } else {
          console.log('❌ AUTHENTICATION FAILED:', parsed.error?.message);
        }
      } catch (e) {
        console.log('Response:', data);
      }
    });
  });
  
  req.on('error', (e) => console.error('REST Error:', e));
  req.write(data);
  req.end();
}

test().catch(e => console.error(e));