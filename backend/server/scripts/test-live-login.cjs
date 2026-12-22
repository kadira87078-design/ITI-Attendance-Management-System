const https = require("https");

const API_KEY = "AIzaSyB3XcZqKqKqKqKqKqKqKqKqKqKqKqKqKqK"; // We'll fetch this from the live site

async function getApiKey() {
  return new Promise((resolve, reject) => {
    https.get("https://iti-attendance-system-dd901.web.app/__/auth/iframe", (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        const match = data.match(/apiKey["':]\s*["']([^"']+)["']/);
        if (match) resolve(match[1]);
        else reject(new Error("API key not found"));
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
            resolve({ success: false, error: parsed.error?.message || "Unknown error" });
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
    const apiKey = await getApiKey();
    console.log("API Key found:", apiKey.substring(0, 10) + "...");
    
    console.log("Testing login...");
    const result = await testLogin(apiKey);
    if (result.success) {
      console.log("✅ LOGIN SUCCESS!");
      console.log("UID:", result.localId);
      console.log("ID Token (first 50 chars):", result.idToken.substring(0, 50) + "...");
    } else {
      console.log("❌ LOGIN FAILED:", result.error);
    }
  } catch (e) {
    console.error("Error:", e.message);
  }
})();