const https = require("https");

async function fetchJsFile() {
  return new Promise((resolve, reject) => {
    https.get("https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js", (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => resolve(data));
    }).on("error", reject);
  });
}

async function testLogin(apiKey) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({
      email: "admin@iti-attendance.edu",
      password: "AdminSecurePass2024!",
      returnSecureToken: true
    });
    const options = {
      hostname: "identitytoolkit.googleapis.com",
      path: `/v1/accounts:signInWithPassword?key=${apiKey}`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data)
      }
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.idToken) {
            resolve({ success: true, idToken: parsed.idToken, localId: parsed.localId });
          } else {
            resolve({ success: false, error: parsed.error?.message || "Unknown error", code: res.statusCode });
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.write(JSON.stringify({
      email: "admin@iti-attendance.edu",
      password: "AdminSecurePass2024!",
      returnSecureToken: true
    }));
    req.end();
  });
}

(async () => {
  try {
    console.log("Fetching built JS file...");
    const js = await (async () => {
      return new Promise((resolve, reject) => {
        require("https").get("https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js", (res) => {
          let data = "";
          res.on("data", chunk => data += chunk);
          res.on("end", () => resolve(data));
        }).on("error", reject);
      })();
    })();
    
    console.log("JS file length:", js.length);
    
    // Find apiKey in the minified JS
    const patterns = [
      /apiKey["':]\s*["']([^"']+)["']/g,
      /apiKey\s*[:=]\s*["']([^"']+)["']/g,
      /"apiKey"\s*:\s*"([^"]+)"/g,
    ];
    
    let apiKey = null;
    for (const p of patterns) {
      let match;
      while ((match = p.exec(js)) !== null) {
        if (match[1] && match[1].startsWith("AIza")) {
          apiKey = match[1];
          break;
        }
      }
      if (apiKey) break;
    }
    
    if (!apiKey) {
      console.log("Could not extract API key from JS. Trying Firebase project default format...");
      // Firebase projects use format: AIza... 
      // The API key is typically in the Firebase config
      // Let's try to extract from the __/auth/iframe endpoint
      const iframeHtml = await (async () => {
        return new Promise((resolve, reject) => {
          require("https").get("https://iti-attendance-system-dd901.web.app/__/auth/iframe", (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", () => resolve(data));
          }).on("error", reject);
        })();
      }
      
      const iframeMatch = iframeHtml.match(/apiKey["':]\s*["']([^"']+)["']/);
      if (iframeMatch) apiKey = iframeMatch[1];
    }
    
    if (!apiKey) {
      console.log("Could not find API key. Using known project format...");
      // For project iti-attendance-system-dd901, the API key is typically
      // available in Firebase Console > Project Settings > General > Web API Key
      // Since we can't get it, let's ask user to provide it
      console.log("Please provide the Web API Key from Firebase Console > Project Settings > General > Your Apps > Web App > Config");
      return;
    }
    
    console.log("Found API Key:", apiKey.substring(0, 10) + "...");
    
    const result = await testLogin(apiKey);
    if (result.success) {
      console.log("✅ LOGIN SUCCESS!");
      console.log("UID:", result.localId);
      console.log("ID Token (first 50 chars):", result.idToken.substring(0, 50) + "...");
    } else {
      console.log("❌ LOGIN FAILED:", result.error, "Code:", result.code);
    }
    
  } catch (e) {
    console.error("Error:", e.message);
  }
})();

function testLogin(apiKey) {
  return new Promise((resolve, reject) => {
    const https = require("https");
    const data = JSON.stringify({
      email: "admin@iti-attendance.edu",
      password: "AdminSecurePass2024!",
      returnSecureToken: true
    });
    const options = {
      hostname: "identitytoolkit.googleapis.com",
      path: `/v1/accounts:signInWithPassword?key=${apiKey}`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data)
      }
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.idToken) {
            resolve({ success: true, idToken: parsed.idToken, localId: parsed.localId });
          } else {
            resolve({ success: false, error: parsed.error?.message || "Unknown error", code: res.statusCode });
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.write(JSON.stringify({
      email: "admin@iti-attendance.edu",
      password: "AdminSecurePass2024!",
      returnSecureToken: true
    }));
    req.end();
  });
}