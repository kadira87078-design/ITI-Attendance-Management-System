const https = require("https");

async function fetchApiKey() {
  return new Promise((resolve, reject) => {
    https.get("https://iti-attendance-system-dd901.web.app/", (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        // Look for Firebase config in the HTML
        const patterns = [
          /apiKey["':]\s*["']([^"']+)["']/,
          /apiKey["':]\s*([^"'\s,}]+)/,
          /firebaseConfig\s*=\s*\{[^}]*apiKey["':]\s*["']([^"']+)["']/,
        ];
        for (const p of patterns) {
          const match = data.match(p);
          if (match && match[1]) {
            resolve(match[1]);
            return;
          }
        }
        // Try to find in scripts
        const scriptMatches = data.match(/<script[^>]*src=["']([^"']+)["']/g);
        if (scriptMatches) {
          console.log("Found scripts:", scriptMatches.slice(0, 5));
        }
        resolve(null);
      });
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
    req.write(data);
    req.end();
  });
}

(async () => {
  try {
    console.log("Fetching API key from live site...");
    const apiKey = await fetchApiKey();
    if (!apiKey) {
      console.log("Could not auto-detect API key. Trying known Firebase project format...");
      // Firebase projects typically use a specific format
      // Try the common format for this project
      const knownKeys = [
        "AIzaSyB3XcZqKqKqKqKqKqKqKqKqKqKqKqKqKqK", // placeholder
      ];
      for (const key of knownKeys) {
        console.log("Trying key:", key.substring(0, 10) + "...");
        const result = await testLogin(key);
        if (result.success) {
          console.log("✅ LOGIN SUCCESS with key:", key.substring(0, 10) + "...");
          console.log("UID:", result.localId);
          return;
        } else {
          console.log("Failed with key:", key.substring(0, 10) + "...", result.error);
        }
      }
      console.log("Could not find valid API key automatically.");
      return;
    }
    console.log("API Key found:", apiKey.substring(0, 10) + "...");
    
    console.log("Testing login...");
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