const { chromium } = require('playwright');
const admin = require('firebase-admin');
const path = require('path');

const serviceAccountPath = path.join('C:\\secrets', 'iti-attendance-system-dd901-firebase-adminsdk-fbsvc-f0c6b43dd3.json');
admin.initializeApp({
  credential: admin.credential.cert(serviceAccountPath),
  projectId: 'iti-attendance-system-dd901'
});
const auth = admin.auth();

const TEST_PASSWORD = 'TestPass123456';

async function setPassword(password) {
  await auth.updateUser('T23gEp8ex5UT8wHvYEbmpdcRzYe2', { password });
  console.log('Password set on Firebase Auth');
}

async function runAdminLoginTest() {
  await setPassword(TEST_PASSWORD);
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const failedRequests = [];
  const authRequests = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
    console.log(`[${msg.type()}] ${msg.text()}`);
  });
  page.on('pageerror', error => {
    consoleErrors.push(error.message);
  });
  page.on('response', response => {
    if (!response.ok()) {
      failedRequests.push({
        url: response.url(),
        status: response.status(),
        statusText: response.statusText()
      });
    }
    if (response.url().includes('identitytoolkit.googleapis.com') || response.url().includes('signInWithPassword') || response.url().includes('verifyLoginId')) {
      authRequests.push({
        url: response.url(),
        status: response.status(),
        statusText: response.statusText()
      });
    }
  });
  
  page.on('request', request => {
    if (request.url().includes('identitytoolkit.googleapis.com') || request.url().includes('signInWithPassword') || request.url().includes('verifyLoginId') || request.url().includes('/call/')) {
      const postData = request.postData();
      if (postData) {
        console.log('>>> Request:', request.method(), request.url(), postData);
      } else {
        console.log('>>> Request:', request.method(), request.url());
      }
    }
  });

  try {
    console.log('Navigating to login page...');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });

    console.log('Waiting for login form...');
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    console.log('Login ID entered');
    
    await page.fill('input[type="password"]', TEST_PASSWORD);
    console.log('Password entered');
    
    await page.click('button[type="submit"]');
    console.log('Sign in clicked');
    
    // Wait longer for the full flow
    await page.waitForTimeout(10000);
    
    const errorMsg = await page.textContent('.error-banner, .error, [role="alert"], .alert-error, .text-red, .text-danger').catch(() => null);
    if (errorMsg) {
      console.log('❌ Login error displayed:', errorMsg.trim());
    }
    
    const currentUrl = page.url();
    console.log('Current URL:', currentUrl);
    
    const isDashboard = currentUrl.includes('/dashboard');
    console.log('Is dashboard:', isDashboard);
    
    return {
      success: isDashboard,
      currentUrl,
      consoleErrors,
      failedRequests,
      authRequests,
      error: errorMsg || null
    };

  } catch (e) {
    console.error('Test error:', e.message);
    return {
      success: false,
      error: e.message,
      consoleErrors,
      failedRequests,
      authRequests
    };
  } finally {
    await browser.close();
  }
}

runAdminLoginTest().then(result => {
  console.log('\n=== ADMIN LOGIN TEST RESULT ===');
  console.log('Success:', result.success);
  console.log('Current URL:', result.currentUrl);
  console.log('Console errors:', result.consoleErrors.length);
  console.log('Failed requests:', result.failedRequests.length);
  console.log('Auth requests:', result.authRequests.length);
  result.authRequests.forEach(r => console.log('  ', r.status, r.url));
  if (result.error) {
    console.log('Error:', result.error);
  }
  if (result.consoleErrors.length > 0) {
    console.log('\nConsole Errors:');
    result.consoleErrors.forEach(e => console.log('  -', e));
  }
  if (result.failedRequests.length > 0) {
    console.log('\nFailed Requests:');
    result.failedRequests.forEach(r => console.log('  -', r.status, r.url));
  }
  
  process.exit(result.success ? 0 : 1);
}).catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});