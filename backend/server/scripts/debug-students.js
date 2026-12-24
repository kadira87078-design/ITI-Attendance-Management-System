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
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
    console.log(`[${msg.type()}] ${msg.text()}`);
  });
  page.on('pageerror', error => {
    consoleErrors.push(error.message);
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
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 20000 });
    await page.waitForTimeout(3000);
    console.log('✓ Admin login successful');

    // Go to Students page
    await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Students', { timeout: 15000 });
    await page.waitForTimeout(2000);
    
    // Check page content
    const pageContent = await page.textContent('body');
    console.log('Page content preview:', pageContent.substring(0, 1000));
    
    // Check for Add student button
    const addStudentBtn = await page.locator('text=Add student').first();
    const isVisible = await addStudentBtn.isVisible().catch(() => false);
    console.log('Add student button visible:', isVisible);
    
    // Check for Import Students link
    const importStudentsLink = await page.locator('text=Import Students').first();
    const isImportVisible = await importStudentsLink.isVisible().catch(() => false);
    console.log('Import Students link visible:', isImportVisible);
    
    // Check user role and permissions via console
    const userInfo = await page.evaluate(() => {
      // Try to access the React context
      const root = document.querySelector('#root');
      return {
        localStorage: Object.keys(localStorage).filter(k => k.startsWith('firebase:authUser:')),
        sessionStorage: Object.keys(sessionStorage)
      };
    });
    console.log('User info:', userInfo);
    
    // Check all buttons
    const buttons = await page.evaluate(() => {
      const allButtons = document.querySelectorAll('button, a.btn, a[class*="btn"]');
      return Array.from(allButtons).map(b => ({
        text: b.textContent.trim(),
        tagName: b.tagName,
        className: b.className,
        visible: b.offsetParent !== null
      }));
    });
    console.log('All buttons:', buttons.filter(b => b.text.includes('Add') || b.text.includes('Import') || b.text.includes('Student')));

  } catch (e) {
    console.error('Test error:', e.message);
  } finally {
    await browser.close();
  }
}

runDebugTest().catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});