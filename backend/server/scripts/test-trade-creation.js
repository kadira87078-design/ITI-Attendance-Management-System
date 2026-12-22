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

async function runTradeCreationTest() {
  await setPassword(TEST_PASSWORD);
  
  const browser = await chromium.launch({ headless: false });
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
      timeout: 120000 
    });

    console.log('Waiting for login form...');
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    
    await page.fill('input[name="email"]', 'admin@iti-attendance.edu');
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    console.log('Sign in clicked');
    
    await page.waitForURL('**/dashboard', { timeout: 10000 });
    console.log('Login successful, on dashboard');

    // Wait for the user profile to load (AuthProvider loads it)
    await page.waitForTimeout(3000);
    
    // Check localStorage after login
    const storageAfterLogin = await page.evaluate(() => {
      return {
        localStorageKeys: Object.keys(localStorage),
        sessionStorageKeys: Object.keys(sessionStorage),
        firebaseKeys: Object.keys(localStorage).filter(k => k.startsWith('firebase:authUser:'))
      };
    });
    console.log('Storage after login:', storageAfterLogin);
    
    // Check dashboard content to verify user is logged in
    const dashboardContent = await page.textContent('body');
    console.log('Dashboard contains user name:', dashboardContent.includes('Admin') || dashboardContent.includes('admin'));
    console.log('Dashboard contains logout:', dashboardContent.includes('Logout') || dashboardContent.includes('logout'));
    
    // Check if the user role is in the React context by looking for role-specific elements
    const roleElements = await page.evaluate(() => {
      const body = document.body.innerText;
      return {
        hasAdmin: body.includes('Admin') || body.includes('admin'),
        hasPrincipal: body.includes('Principal') || body.includes('principal'),
        hasTeacher: body.includes('Teacher') || body.includes('teacher'),
        hasStudent: body.includes('Student') || body.includes('student'),
        hasTradeCreate: body.includes('Add trade') || body.includes('Add Trade'),
        hasDashboard: body.includes('Dashboard') || body.includes('dashboard'),
      };
    });
    console.log('Role elements:', roleElements);

    // Check user role and permissions
    const userInfo = await page.evaluate(() => {
      // Try to access the React context or global state
      const root = document.querySelector('#root');
      return {
        userAgent: navigator.userAgent,
        localStorageKeys: Object.keys(localStorage).filter(k => k.startsWith('firebase:authUser:') || k.includes('auth'))
      };
    });
    console.log('User info:', userInfo);

    // Check if user profile is loaded
    const profileCheck = await page.evaluate(() => {
      // Check if the user profile is in sessionStorage or localStorage
      return {
        sessionProfile: sessionStorage.getItem('lmti-session-profile'),
        localStorageProfile: localStorage.getItem('lmti-session-profile')
      };
    });
    console.log('Profile check:', profileCheck);

    console.log('Navigating to trades page...');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });

    console.log('Waiting for trades page...');
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    
    // Wait for trades to load (wait for "Loading trades…" to disappear)
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    console.log('Trades loaded');
    
    // Check if canCreate is true by evaluating the React component state
    const canCheck = await page.evaluate(() => {
      // Try to find the button in the DOM
      const buttons = document.querySelectorAll('button');
      const addTradeButtons = Array.from(buttons).filter(b => b.textContent.includes('Add trade'));
      return {
        buttonCount: addTradeButtons.length,
        buttons: addTradeButtons.map(b => ({ text: b.textContent, visible: b.offsetParent !== null }))
      };
    });
    console.log('Button check:', canCheck);
    
    // Check the user role and permissions
    const roleCheck = await page.evaluate(() => {
      // Try to access the React DevTools or component state
      return {
        // Check if there's any global React state
        hasReact: typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ !== 'undefined',
        // Check localStorage for any user data
        localStorageKeys: Object.keys(localStorage),
        sessionStorageKeys: Object.keys(sessionStorage)
      };
    });
    console.log('Role check:', roleCheck);
    
    // Check if Add trade button exists
    const addTradeBtn = await page.locator('text=Add trade').first();
    if (await addTradeBtn.isVisible()) {
      console.log('Add trade button found, clicking...');
      await addTradeBtn.click();
      
      // Wait for modal to open
      await page.waitForSelector('div[role="dialog"][aria-label="Add trade"]', { timeout: 5000 });
      console.log('Modal opened');
      
      // Fill trade form inside the modal
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="code"]', 'TESTT');
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="name"]', 'Test Trade');
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="capacity"]', '50');
      await page.selectOption('div[role="dialog"][aria-label="Add trade"] select[name="level"]', 'SR');
      await page.selectOption('div[role="dialog"][aria-label="Add trade"] select[name="status"]', 'Active');
      
      console.log('Submitting trade form...');
      // Click the submit button inside the modal
      await page.click('div[role="dialog"][aria-label="Add trade"] button:has-text("Add trade")');
      
      // Wait for response
      await page.waitForTimeout(5000);
      
      // Check for success or error
      const errorBanner = await page.locator('.error-banner[role="alert"]').first();
      if (await errorBanner.isVisible()) {
        const errorText = await errorBanner.textContent();
        console.log('Error:', errorText);
      } else {
        const successBanner = await page.locator('.error-banner[role="status"]').first();
        if (await successBanner.isVisible()) {
          const successText = await successBanner.textContent();
          console.log('Success:', successText);
        } else {
          console.log('No visible error/success banner');
        }
      }
    } else {
      console.log('Add trade button not visible');
      
      // Debug: check the trades page content and canCreate state
      const tradesPageDebug = await page.evaluate(() => {
        const body = document.body.innerText;
        const buttons = document.querySelectorAll('button');
        return {
          bodyLength: body.length,
          bodyPreview: body.substring(0, 500),
          buttons: Array.from(buttons).map(b => ({ text: b.textContent, class: b.className })),
          hasCreateForm: body.includes('Code') && body.includes('Trade name'),
        };
      });
      console.log('Trades page debug:', tradesPageDebug);
    }

    return {
      success: true,
      consoleErrors,
      failedRequests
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

runTradeCreationTest().then(result => {
  console.log('\n=== TRADE CREATION TEST RESULT ===');
  console.log('Success:', result.success);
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
  if (result.error) {
    console.log('Error:', result.error);
  }
}).catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});