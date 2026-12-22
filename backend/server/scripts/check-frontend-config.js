const https = require('https');

https.get('https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js', (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    // Search for all occurrences of "AIza"
    let ai = data.indexOf('AIza');
    while (ai !== -1) {
      console.log('Found AIza at:', ai, data.substring(ai, ai+50));
      ai = data.indexOf('AIza', ai + 1);
    }
    
    // Search for "projectId"
    let pi = data.indexOf('projectId');
    while (pi !== -1) {
      console.log('Found projectId at:', pi, data.substring(pi, pi+60));
      pi = data.indexOf('projectId', pi + 1);
    }
    
    // Search for "authDomain"
    let ad = data.indexOf('authDomain');
    while (ad !== -1) {
      console.log('Found authDomain at:', ad, data.substring(ad, ad+60));
      ad = data.indexOf('authDomain', ad + 1);
    }
    
    // Search for "apiKey"
    let ak = data.indexOf('apiKey');
    while (ak !== -1) {
      console.log('Found apiKey at:', ak, data.substring(ak, ak+60));
      ak = data.indexOf('apiKey', ak + 1);
    }
  });
}).on('error', console.error);