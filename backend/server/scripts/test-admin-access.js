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

async function runAdminAccessTest() {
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
    // Login
    console.log('Logging in...');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 10000 });
    await page.waitForTimeout(3000);
    console.log('✓ Login successful');

    // Check Dashboard
    console.log('\n=== DASHBOARD ===');
    const dashboardText = await page.textContent('body');
    console.log('Dashboard loaded:', dashboardText.includes('Dashboard'));
    console.log('Shows trades:', dashboardText.includes('Trades') || dashboardText.includes('trades'));

    // Check Trades page
    console.log('\n=== TRADES PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    
    const tradesText = await page.textContent('body');
    console.log('Trades page loaded:', tradesText.includes('Trades'));
    
    // Count trades shown
    const tradeRows = await page.evaluate(() => {
      const rows = document.querySelectorAll('table tbody tr, .data-table tbody tr');
      return rows.length;
    });
    console.log('Trade rows visible:', tradeRows);

    // Check Teachers page
    console.log('\n=== TEACHERS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/teachers', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Teachers', { timeout: 15000 });
    
    const teachersText = await page.textContent('body');
    console.log('Teachers page loaded:', teachersText.includes('Teachers'));
    
    const teacherRows = await page.evaluate(() => {
      const rows = document.querySelectorAll('table tbody tr, .data-table tbody tr');
      return rows.length;
    });
    console.log('Teacher rows visible:', teacherRows);

    // Check Students page
    console.log('\n=== STUDENTS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Students', { timeout: 15000 });
    
    const studentsText = await page.textContent('body');
    console.log('Students page loaded:', studentsText.includes('Students'));
    
    const studentRows = await page.evaluate(() => {
      const rows = document.querySelectorAll('table tbody tr, .data-table tbody tr');
      return rows.length;
    });
    console.log('Student rows visible:', studentRows);

    // Check Assignments page
    console.log('\n=== ASSIGNMENTS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/assign', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Assign', { timeout: 15000 });
    
    const assignText = await page.textContent('body');
    console.log('Assignments page loaded:', assignText.includes('Assign'));

    // Check Principals page
    console.log('\n=== PRINCIPALS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/principals', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Principals', { timeout: 15000 });
    
    const principalsText = await page.textContent('body');
    console.log('Principals page loaded:', principalsText.includes('Principals'));

    // Check Attendance page
    console.log('\n=== ATTENDANCE PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/attendance', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Attendance', { timeout: 15000 });
    
    const attendanceText = await page.textContent('body');
    console.log('Attendance page loaded:', attendanceText.includes('Attendance'));

    // Check Holidays page
    console.log('\n=== HOLIDAYS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/holidays', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Holidays', { timeout: 15000 });
    
    const holidaysText = await page.textContent('body');
    console.log('Holidays page loaded:', holidaysText.includes('Holidays'));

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

runAdminAccessTest().then(result => {
  console.log('\n=== ADMIN ACCESS TEST RESULT ===');
  console.log('Overall success:', result.success);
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