const https = require('https');

https.get('https://iti-attendance-system-dd901.web.app', (res) => {
  console.log('Headers:');
  console.log('Content-Security-Policy:', res.headers['content-security-policy']);
  console.log('X-Content-Type-Options:', res.headers['x-content-type-options']);
  console.log('X-Frame-Options:', res.headers['x-frame-options']);
  console.log('Referrer-Policy:', res.headers['referrer-policy']);
}).on('error', console.error);