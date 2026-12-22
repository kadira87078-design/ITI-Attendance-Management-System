const https = require('https');

https.get('https://iti-attendance-system-dd901.web.app', (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    // Save HTML to file for inspection
    require('fs').writeFileSync('index.html', data);
    console.log('HTML saved to index.html, length:', data.length);
    
    // Look for Firebase config in the HTML
    const patterns = [
      /apiKey["':]\s*["']([^"']+)["']/g,
      /VITE_FIREBASE_API_KEY["':]\s*["']([^"']+)["']/g,
      /firebaseConfig\s*=\s*\{[^}]*apiKey["':]\s*["']([^"']+)["']/g
    ];
    for (const p of patterns) {
      let match;
      while ((match = p.exec(data)) !== null) {
        console.log('Found:', match[1]);
      }
    }
    // Also look in script tags
    const scriptMatches = data.match(/<script[^>]*src=["']([^"']+)["']/g);
    if (scriptMatches) {
      console.log('Scripts found:', scriptMatches.slice(0, 5));
    }
    
    // Check the JS bundle
    const jsUrl = 'https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js';
    https.get(jsUrl, (res) => {
      let jsData = '';
      res.on('data', chunk => jsData += chunk);
      res.on('end', () => {
        require('fs').writeFileSync('bundle.js', jsData);
        console.log('JS bundle saved, length:', jsData.length);
        
        // Look for API key in JS bundle
        const jsPatterns = [
          /apiKey["':]\s*["']([^"']+)["']/g,
          /VITE_FIREBASE_API_KEY["':]\s*["']([^"']+)["']/g
        ];
        for (const p of jsPatterns) {
          let match;
          while ((match = p.exec(jsData)) !== null) {
            console.log('JS Found:', match[1]);
          }
        }
      });
    }).on('error', console.error);
  });
}).on('error', console.error);