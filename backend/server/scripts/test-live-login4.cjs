const https = require("https");

async function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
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

async function findApiKey() {
  // Try the built JS file
  const js = await fetchUrl("https://iti-attendance-system-dd901.web.app/assets/index-D2pZjXtP.js");
  console.log("JS file length:", js.length);
  
  const patterns = [
    /apiKey["':]\s*["']([^"']+)["']/g,
    /apiKey\s*[:=]\s*["']([^"']+)["']/g,
    /"apiKey"\s*:\s*"([^"]+)"/g,
  ];
  
  for (const p of patterns) {
    let match;
    while ((match = p.exec(js)) !== null) {
      if (match[1] && match[1].startsWith("AIza")) {
        return match[1];
      }
    }
  }
  
  // Try the iframe
  const iframeHtml = await fetchUrl("https://iti-attendance-system-dd901.web.app/__/auth/iframe");
  const iframeMatch = iframeHtml.match(/apiKey["':]\s*["']([^"']+)["']/);
  if (iframeMatch && iframeMatch[1].startsWith("AIza")) {
    return iframeMatch[1];
  }
  
  return null;
}

async function main() {
  try {
    console.log("Searching for API key in built assets...");
    const apiKey = await findApiKey();
    
    if (!apiKey) {
      console.log("Could not auto-detect API key.");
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
}

function testLogin(apiKey) {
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

main().catch(e => console.error("Error:", e.message));