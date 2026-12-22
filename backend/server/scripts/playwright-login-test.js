const { chromium } = require('playwright');
const admin = require('firebase-admin');
const https = require('https');
const path = require('path');

const serviceAccountPath = path.join('C:\\secrets', 'iti-attendance-system-dd901-firebase-adminsdk-fbsvc-f0c6b43dd3.json');
admin.initializeApp({
  credential: admin.credential.cert(serviceAccountPath),
  projectId: 'iti-attendance-system-dd901'
});
const auth = admin.auth();

const PRODUCTION_URL = 'https://iti-attendance-system-dd901.web.app/login';
const ADMIN_EMAIL = 'admin@iti-attendance.edu';
const ADMIN_UID = 'T23gEp8ex5UT8wHvYEbmpdcRzYe2';
const API_KEY = 'AIzaSyBiLbRQLIcEtyWGhxx_mMcFO5YZO2z8itI';

// Simple password without special chars that could cause form issues
const TEST_PASSWORD = 'TestPass123456';

async function setPassword(password) {
  await auth.updateUser('T23gEp8ex5UT8wHvYEbmpdcRzYe2', { password });
  console.log('Password set on Firebase Auth');
}

async function verifyAuth(password) {
  return new Promise((resolve, reject) => {
    const authData = JSON.stringify({
      email: 'admin@iti-attendance.edu',
      password: password,
      returnSecureToken: true
    });
    const options = {
      hostname: 'identitytoolkit.googleapis.com',
      path: '/v1/accounts:signInWithPassword?key=AIzaSyBiLbRQLIcEtyWGhxx_mMcFO5YZO2z8itI',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(authData) }
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.idToken) {
            console.log('✅ Firebase Auth verification: OK (UID:', parsed.localId + ')');
            resolve(parsed.idToken);
          } else {
            reject(new Error('Auth failed: ' + parsed.error?.message));
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.write(authData);
    req.end();
  });
}

async function runPlaywrightTest(password) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  // Capture console errors
  const consoleErrors = [];
  const consoleLogs = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
    consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
  });
  
  page.on('pageerror', error => {
    consoleErrors.push(error.message);
  });

  // Capture network failures
  const failedRequests = [];
  const authRequests = [];
  const authRequestBodies = [];
  page.on('response', response => {
    if (!response.ok()) {
      failedRequests.push({
        url: response.url(),
        status: response.status(),
        statusText: response.statusText()
      });
    }
    if (response.url().includes('identitytoolkit.googleapis.com') || response.url().includes('signInWithPassword')) {
      authRequests.push({
        url: response.url(),
        status: response.status(),
        statusText: response.statusText()
      });
    }
  });
  
  page.on('request', request => {
    if (request.url().includes('identitytoolkit.googleapis.com') || request.url().includes('signInWithPassword')) {
      const postData = request.postData();
      if (postData) {
        authRequestBodies.push({
          url: request.url(),
          method: request.method(),
          postData: postData
        });
        console.log('Firebase Auth Request:', request.url(), postData);
      }
    }
    // Log all requests to see what's happening
    if (request.url().includes('googleapis') || request.url().includes('firebase') || request.url().includes('identitytoolkit')) {
      console.log('Firebase-related request:', request.method(), request.url());
    }
  });
  
  page.on('requestfailed', request => {
    console.log('Request failed:', request.url(), request.failure()?.errorText);
  });

  try {
    console.log('Navigating to login page...');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });

    // Wait for login form
    console.log('Waiting for login form...');
    const emailSelector = 'input[name="loginId"], input[name="email"], input[type="email"], input[id="email"], input[id="loginId"], input[placeholder*="email" i], input[placeholder*="Login" i], input[placeholder*="username" i]';
    await page.waitForSelector(emailSelector, { timeout: 15000 });
    
    // Check what input elements exist
    const inputs = await page.evaluate(() => {
      const allInputs = document.querySelectorAll('input');
      return Array.from(allInputs).map(input => ({
        name: input.name,
        type: input.type,
        id: input.id,
        placeholder: input.placeholder,
        value: input.value,
        className: input.className
      }));
    });
    console.log('All inputs:', JSON.stringify(inputs, null, 2));
    
    // Fill login ID
    await page.fill(emailSelector, 'admin@iti-attendance.edu');
    console.log('Login ID entered');

    // Fill password
    await page.fill('input[name="password"], input[type="password"], input[id="password"], input[placeholder*="password" i]', password);
    console.log('Password entered');

    // Check email value before submit
    const beforeSubmit = await page.evaluate(() => {
      const form = document.querySelector('form');
      const emailInput = form ? form.querySelector('input[name="email"], input[type="email"], input[placeholder*="email" i], input[placeholder*="Login" i], input[placeholder*="username" i]') : null;
      const passwordInput = form ? form.querySelector('input[type="password"]') : null;
      const identifier = emailInput?.value || '';
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier);
      return { identifier, looksLikeEmail, emailValue: emailInput?.value, passwordValue: passwordInput?.value };
    });
    console.log('Before submit:', JSON.stringify(beforeSubmit, null, 2));

    // Click sign in
    await page.click('button[type="submit"], button:has-text("Sign in"), button:has-text("Login")');
    console.log('Sign in clicked');

    // Wait for the request to complete
    await page.waitForTimeout(5000);

    // Check for error message
    const errorMsg = await page.textContent('.error-banner, .error, [role="alert"], .alert-error, .text-red, .text-danger').catch(() => null);
    if (errorMsg) {
      console.log('❌ Login error displayed:', errorMsg.trim());
    }

    // Debug: check what's happening in the login flow
    const debugInfo = await page.evaluate(() => {
      // Check if the auth service is accessible
      const hasAuthModule = typeof window.authService !== 'undefined';
      const hasFirebaseAuth = typeof window.firebase !== 'undefined' && window.firebase.auth;
      
      // Check the login form state
      const form = document.querySelector('form');
      const emailInput = form ? form.querySelector('input[name="email"], input[type="email"], input[placeholder*="email" i], input[placeholder*="Login" i], input[placeholder*="username" i]') : null;
      const passwordInput = form ? form.querySelector('input[type="password"]') : null;
      
      // Check if the identifier looks like email
      const identifier = emailInput?.value || '';
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier);
      
      return {
        hasAuthModule,
        hasFirebaseAuth,
        identifier,
        looksLikeEmail,
        emailValue: emailInput?.value,
        passwordValue: passwordInput?.value,
        formExists: !!form
      };
    });
    console.log('Debug info:', JSON.stringify(debugInfo, null, 2));
    
    // Check if signInWithEmailAndPassword was actually called by evaluating the auth state
    const authStateCheck = await page.evaluate(() => {
      return {
        currentUser: typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : 'firebase not found',
        authInstance: typeof firebase !== 'undefined' ? 'found' : 'not found'
      };
    });
    console.log('Auth state:', JSON.stringify(authStateCheck, null, 2));

    // Get current URL
    const currentUrl = page.url();
    console.log('Current URL after login attempt:', currentUrl);
    
    // Check if we're on dashboard
    const isDashboard = currentUrl.includes('/dashboard');
    console.log('Is dashboard:', isDashboard);

    // Check localStorage for auth state
    const authLocalStorage = await page.evaluate(() => {
      const keys = Object.keys(localStorage);
      return keys.filter(k => k.startsWith('firebase:authUser:') || k.includes('auth')).map(k => ({ key: k, value: localStorage.getItem(k) }));
    });
    console.log('Auth localStorage keys:', authLocalStorage.length);

    // Get page title and check for dashboard elements
    const hasDashboard = await page.$('text=Dashboard, text=Admin Dashboard, [href="/dashboard"], nav, .sidebar, .dashboard').catch(() => false);
    console.log('Dashboard elements present:', !!hasDashboard);

    const finalTitle = await page.title();
    console.log('Page title:', finalTitle);

    return {
      success: page.url().includes('/dashboard'),
      url: page.url(),
      consoleErrors,
      failedRequests,
      authRequests,
      authRequestBodies,
      title: finalTitle,
      hasDashboard: !!hasDashboard
    };

  } catch (e) {
    console.error('Playwright test error:', e.message);
    return {
      success: false,
      error: e.message,
      consoleErrors,
      failedRequests
    };
  } finally {
    await browser.close();
  }
}

async function main() {
  // Set password
  await setPassword(TEST_PASSWORD);
  
  // Verify auth
  await verifyAuth(TEST_PASSWORD);
  
  // Run Playwright test
  const result = await runPlaywrightTest(TEST_PASSWORD);
  
  console.log('\n=== TEST RESULT ===');
  console.log('Success:', result.success);
  console.log('Final URL:', result.url);
  console.log('Console errors:', result.consoleErrors.length);
  console.log('Failed requests:', result.failedRequests.length);
  
  if (result.consoleErrors.length > 0) {
    console.log('\nConsole Errors:');
    result.consoleErrors.forEach(e => console.log('  -', e));
  }
  
  if (result.failedRequests.length > 0) {
    console.log('\nFailed Requests:');
    result.failedRequests.forEach(r => console.log('  -', r.status, r.url));
  }
  
  return result;
}

async function setPassword(password) {
  await auth.updateUser('T23gEp8ex5UT8wHvYEbmpdcRzYe2', { password });
  console.log('Password set on Firebase Auth');
}

main().catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});