const https = require('https');

https.get('https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js', (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    // Search for authDomain value
    let idx = data.indexOf('authDomain:');
    while (idx !== -1) {
      console.log('Found authDomain at:', idx, data.substring(idx, idx+100));
      idx = data.indexOf('authDomain:', idx + 1);
    }
    
    // Search for the actual authDomain value in the config
    const configIdx = data.indexOf('firebaseConfig');
    if (configIdx !== -1) {
      console.log('firebaseConfig found at:', configIdx);
      console.log('Config snippet:', data.substring(configIdx, configIdx + 500));
    }
  });
}).on('error', console.error);