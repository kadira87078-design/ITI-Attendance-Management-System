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
  
  // Authenticate via REST to get ID token
  const apiKey = 'AIzaSyBiLbRQLIcEtyWGhxx_mMcFO5YZO2z8itI';
  
  const authData = JSON.stringify({
    email: 'admin@iti-attendance.edu',
    password: testPassword,
    returnSecureToken: true
  });
  
  const authOptions = {
    hostname: 'identitytoolkit.googleapis.com',
    path: '/v1/accounts:signInWithPassword?key=' + apiKey,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(authData)
    }
  };
  
  console.log('Authenticating...');
  
  const authReq = https.request(authOptions, (res) => {
    let authData = '';
    res.on('data', chunk => authData += chunk);
    res.on('end', () => {
      try {
        const parsed = JSON.parse(authData);
        if (parsed.idToken) {
          console.log('✅ Auth success, UID:', parsed.localId);
          
          // Now use ID token to read Firestore document via REST
          const firestoreUrl = 'https://firestore.googleapis.com/v1/projects/iti-attendance-system-dd901/databases/(default)/documents/admins/' + uid;
          
          const fsOptions = {
            hostname: 'firestore.googleapis.com',
            path: '/v1/projects/iti-attendance-system-dd901/databases/(default)/documents/admins/' + uid,
            method: 'GET',
            headers: {
              'Authorization': 'Bearer ' + parsed.idToken,
              'Content-Type': 'application/json'
            }
          };
          
          console.log('Reading Firestore document with ID token...');
          
          const fsReq = https.request(fsOptions, (fsRes) => {
            let fsData = '';
            fsRes.on('data', chunk => fsData += chunk);
            fsRes.on('end', () => {
              console.log('Firestore REST Status:', fsRes.statusCode);
              try {
                const parsed = JSON.parse(fsData);
                console.log('Firestore Response:', JSON.stringify(parsed, null, 2));
              } catch (e) {
                console.log('Raw response:', fsData);
              }
            });
          });
          
          fsReq.on('error', (e) => console.error('Firestore REST Error:', e));
          fsReq.end();
          
        } else {
          console.log('❌ Auth failed:', parsed.error?.message);
        }
      } catch (e) {
        console.log('Auth response error:', e.message);
      }
    });
  });
  
  authReq.on('error', (e) => console.error('Auth Error:', e));
  authReq.write(authData);
  authReq.end();
}

test().catch(e => console.error(e));