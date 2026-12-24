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

async function testBothIssues() {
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
  });

  const results = {
    adminLogin: false,
    adminStudentsPage: false,
    adminCreateStudentNoTrade: false,
    teacherLogin: false,
    teacherTradesPage: false,
    teacherSeesBothTrades: false,
    consoleErrors: [],
    failedRequests: []
  };

  try {
    // ========== ADMIN LOGIN ==========
    console.log('\n=== ADMIN LOGIN ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 20000 });
    await page.waitForTimeout(3000);
    results.adminLogin = true;
    console.log('✓ Admin login successful');

    // ========== ADMIN STUDENTS PAGE ==========
    console.log('\n=== ADMIN STUDENTS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Students', { timeout: 15000 });
    await page.waitForTimeout(3000);
    
    const studentsPageContent = await page.textContent('body');
    console.log('Students page content preview:', studentsPageContent.substring(0, 1000));
    
    if (studentsPageContent.includes('Something went wrong')) {
      console.log('✗ ERROR: "Something went wrong" displayed');
    } else {
      console.log('✓ Students page loaded without error message');
      results.adminStudentsPage = true;
    }
    
    // Check for Add student button
    const addStudentBtn = await page.locator('text=Add student').first();
    const isAddVisible = await addStudentBtn.isVisible().catch(() => false);
    console.log('Add student button visible:', isAddVisible);
    
    // Check for Import Students link
    const importStudentsLink = await page.locator('text=Import Students').first();
    const isImportVisible = await importStudentsLink.isVisible().catch(() => false);
    console.log('Import Students link visible:', isImportVisible);

    // ========== TEACHER LOGIN ==========
    console.log('\n=== TEACHER LOGIN ===');
    // Teacher credentials
    const teacherUid = 'no8R9I2Kj6SwhhX6m0bquVKugQu1';
    const teacherEmail = 'akifshaikh1623@gmail.com';
    await auth.updateUser(teacherUid, { password: 'TeacherPass123' });
    
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    await page.fill('input[name="loginId"]', teacherEmail);
    await page.fill('input[type="password"]', 'TeacherPass123');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 20000 });
    await page.waitForTimeout(3000);
    results.teacherLogin = true;
    console.log('✓ Teacher login successful');

    // ========== TEACHER TRADES PAGE ==========
    console.log('\n=== TEACHER TRADES PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    
    const tradesPageContent = await page.textContent('body');
    console.log('Trades page content preview:', tradesPageContent.substring(0, 1000));
    
    if (tradesPageContent.includes('Trades')) {
      console.log('✓ Teacher trades page loads');
      results.teacherTradesPage = true;
    }
    
    // Check how many trade cards are visible
    const tradeCards = await page.locator('.trade-card').count();
    console.log('Trade cards visible:', tradeCards);
    
    if (tradeCards >= 2) {
      console.log('✓ Teacher sees both assigned trades (AI and ELEC)');
      results.teacherSeesBothTrades = true;
    } else if (tradeCards === 1) {
      console.log('✗ Teacher only sees one trade (should see both AI and ELEC)');
    } else {
      console.log('✗ Teacher sees no trades');
    }

    results.consoleErrors = consoleErrors;
    results.failedRequests = failedRequests;

  } catch (e) {
    console.error('Test error:', e.message);
    results.error = e.message;
    results.consoleErrors = consoleErrors;
    results.failedRequests = failedRequests;
  } finally {
    await browser.close();
  }

  return results;
}

testBothIssues().then(results => {
  console.log('\n=== TEST RESULTS ===');
  console.log('Admin Login:', results.adminLogin ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Students Page:', results.adminStudentsPage ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Login:', results.teacherLogin ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Trades Page:', results.teacherTradesPage ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Sees Both Trades:', results.teacherSeesBothTrades ? '✓ PASS' : '✗ FAIL');
  console.log('Console Errors:', results.consoleErrors.length);
  console.log('Failed Requests:', results.failedRequests.length);
  
  if (results.consoleErrors.length > 0) {
    console.log('\nConsole Errors:');
    results.consoleErrors.forEach(e => console.log('  -', e));
  }
  if (results.failedRequests.length > 0) {
    console.log('\nFailed Requests:');
    results.failedRequests.forEach(r => console.log('  -', r.status, r.url));
  }
  if (results.error) {
    console.log('Error:', results.error);
  }
  
  const passed = Object.values(results).filter(v => v === true).length;
  const total = Object.keys(results).filter(k => typeof results[k] === 'boolean').length;
  console.log(`\nOverall: ${passed}/${total} tests passed`);
  
  process.exit(passed === total ? 0 : 1);
}).catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});