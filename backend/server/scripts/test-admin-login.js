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
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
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
  });

  try {
    console.log('Navigating to login page...');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });

    console.log('Waiting for login form...');
    // The login form has name="loginId" field
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    
    // Fill the loginId field (not email)
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    console.log('Login ID entered');
    
    // Fill password
    await page.fill('input[type="password"]', TEST_PASSWORD);
    console.log('Password entered');
    
    // Verify the form values
    const formValues = await page.evaluate(() => {
      const loginIdInput = document.querySelector('input[name="loginId"]');
      const passwordInput = document.querySelector('input[type="password"]');
      return {
        loginId: loginIdInput?.value,
        password: passwordInput?.value
      };
    });
    console.log('Form values:', formValues);
    
    // Click sign in
    await page.click('button[type="submit"]');
    console.log('Sign in clicked');
    
    // Wait for navigation or error
    await page.waitForTimeout(5000);
    
    // Check for error message
    const errorMsg = await page.textContent('.error-banner, .error, [role="alert"], .alert-error, .text-red, .text-danger').catch(() => null);
    if (errorMsg) {
      console.log('❌ Login error displayed:', errorMsg.trim());
    }
    
    // Check if we're on dashboard
    const currentUrl = page.url();
    console.log('Current URL:', currentUrl);
    
    const isDashboard = currentUrl.includes('/dashboard');
    console.log('Is dashboard:', isDashboard);
    
    // Check localStorage for auth state
    const authLocalStorage = await page.evaluate(() => {
      const keys = Object.keys(localStorage);
      return keys.filter(k => k.startsWith('firebase:authUser:') || k.includes('auth')).map(k => ({ key: k, value: localStorage.getItem(k) }));
    });
    console.log('Auth localStorage keys:', authLocalStorage.length);
    
    return {
      success: isDashboard,
      currentUrl,
      consoleErrors,
      failedRequests,
      error: errorMsg || null
    };

  } catch (e) {
    console.error('Test error:', e.message);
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

runAdminLoginTest().then(result => {
  console.log('\n=== ADMIN LOGIN TEST RESULT ===');
  console.log('Success:', result.success);
  console.log('Current URL:', result.currentUrl);
  console.log('Console errors:', result.consoleErrors.length);
  console.log('Failed requests:', result.failedRequests.length);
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