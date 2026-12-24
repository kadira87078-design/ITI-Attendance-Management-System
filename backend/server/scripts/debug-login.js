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

async function runDebugTest() {
  await setPassword(TEST_PASSWORD);
  
  const browser = await chromium.launch({ headless: false }); // Use headless: false to see what's happening
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const failedRequests = [];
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
    if (response.url().includes('identitytoolkit.googleapis.com') || response.url().includes('signInWithPassword')) {
      console.log('Auth response:', response.status(), response.url());
    }
  });
  
  page.on('request', request => {
    if (request.url().includes('identitytoolkit.googleapis.com') || request.url().includes('signInWithPassword') || request.url().includes('/call/')) {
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
    
    // Check form values
    const formValues = await page.evaluate(() => {
      const loginIdInput = document.querySelector('input[name="loginId"]');
      const passwordInput = document.querySelector('input[type="password"]');
      return {
        loginId: loginIdInput?.value,
        password: passwordInput?.value,
        loginIdPlaceholder: loginIdInput?.placeholder,
        passwordPlaceholder: passwordInput?.placeholder
      };
    });
    console.log('Form values before fill:', formValues);
    
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    console.log('Login ID entered');
    
    await page.fill('input[type="password"]', TEST_PASSWORD);
    console.log('Password entered');
    
    // Verify form values after fill
    const formValuesAfter = await page.evaluate(() => {
      const loginIdInput = document.querySelector('input[name="loginId"]');
      const passwordInput = document.querySelector('input[type="password"]');
      return {
        loginId: loginIdInput?.value,
        password: passwordInput?.value
      };
    });
    console.log('Form values after fill:', formValuesAfter);
    
    await page.click('button[type="submit"]');
    console.log('Sign in clicked');
    
    // Wait for navigation or error
    try {
      await page.waitForURL('**/dashboard', { timeout: 15000 });
      console.log('✓ Navigated to dashboard');
    } catch (e) {
      console.log('Navigation to dashboard timed out');
      const currentUrl = page.url();
      console.log('Current URL:', currentUrl);
      
      // Check for error message
      const errorMsg = await page.textContent('.error-banner, .error, [role="alert"], .alert-error, .text-red, .text-danger').catch(() => null);
      if (errorMsg) {
        console.log('❌ Login error displayed:', errorMsg.trim());
      }
      
      // Check page content
      const pageContent = await page.textContent('body');
      console.log('Page content preview:', pageContent.substring(0, 500));
    }
    
    return {
      consoleErrors,
      failedRequests
    };

  } catch (e) {
    console.error('Test error:', e.message);
    return {
      consoleErrors,
      failedRequests,
      error: e.message
    };
  } finally {
    await browser.close();
  }
}

runDebugTest().then(result => {
  console.log('\n=== DEBUG TEST RESULT ===');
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
}).catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});