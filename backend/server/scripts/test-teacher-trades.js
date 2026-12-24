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

async function testTeacherTradeSection() {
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
    teacherLogin: false,
    teacherDashboard: false,
    teacherTradesPage: false,
    teacherSeesBothTrades: false,
    teacherSeesOnlyAssigned: false,
    consoleErrors: [],
    failedRequests: []
  };

  try {
    // ========== TEACHER LOGIN ==========
    console.log('\n=== TEACHER LOGIN ===');
    const teacherUid = 'no8R9I2Kj6SwhhX6m0bquVKugQu1';
    const teacherLoginId = 'AI01092026@LMIT';  // Use Login ID, not email
    await auth.updateUser(teacherUid, { password: 'TeacherPass123' });
    
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    await page.fill('input[name="loginId"]', teacherLoginId);
    await page.fill('input[type="password"]', 'TeacherPass123');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 20000 });
    await page.waitForTimeout(3000);
    results.teacherLogin = true;
    console.log('✓ Teacher login successful');

    // ========== TEACHER DASHBOARD ==========
    console.log('\n=== TEACHER DASHBOARD ===');
    const dashboardText = await page.textContent('body');
    console.log('Dashboard preview:', dashboardText.substring(0, 500));
    
    // Check for trade stats on dashboard
    if (dashboardText.includes('AI') && dashboardText.includes('ELEC')) {
      console.log('✓ Dashboard shows both AI and ELEC');
      results.teacherDashboard = true;
    } else if (dashboardText.includes('AI') || dashboardText.includes('ELEC')) {
      console.log('⚠ Dashboard shows only one trade');
    } else {
      console.log('? Dashboard trade info not clearly visible');
    }

    // ========== TEACHER TRADES PAGE ==========
    console.log('\n=== TEACHER TRADES PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    
    const tradesPageText = await page.textContent('body');
    console.log('Trades page preview:', tradesPageText.substring(0, 1000));
    
    if (tradesPageText.includes('Trades')) {
      console.log('✓ Teacher trades page loads');
      results.teacherTradesPage = true;
    }
    
    // Check trade cards
    const tradeCards = await page.locator('.trade-card').count();
    console.log('Trade cards visible:', tradeCards);
    
    // Check specific trade codes
    const tradeCodes = await page.evaluate(() => {
      const cards = document.querySelectorAll('.trade-card');
      return Array.from(cards).map(c => {
        const codeEl = c.querySelector('.t-code');
        return codeEl ? codeEl.textContent.trim() : '';
      });
    });
    console.log('Trade codes displayed:', tradeCodes);
    
    if (tradeCodes.includes('AI') && tradeCodes.includes('ELEC')) {
      console.log('✓ Teacher sees both assigned trades (AI and ELEC)');
      results.teacherSeesBothTrades = true;
    } else if (tradeCodes.length === 1) {
      console.log('✗ Teacher only sees one trade:', tradeCodes);
    } else {
      console.log('✗ Teacher sees no trades or unexpected trades');
    }
    
    // Verify unassigned trades are NOT shown
    // Check if any trade code is NOT AI or ELEC
    const unassignedTrades = tradeCodes.filter(c => c && !['AI', 'ELEC'].includes(c));
    if (unassignedTrades.length === 0 && tradeCodes.length > 0) {
      console.log('✓ Teacher does NOT see unassigned trades');
      results.teacherSeesOnlyAssigned = true;
    } else if (unassignedTrades.length > 0) {
      console.log('✗ Teacher sees unassigned trades:', unassignedTrades);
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

testTeacherTradeSection().then(results => {
  console.log('\n=== TEACHER TRADE SECTION TEST RESULTS ===');
  console.log('Teacher Login:', results.teacherLogin ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Dashboard:', results.teacherDashboard ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Trades Page:', results.teacherTradesPage ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Sees Both Trades:', results.teacherSeesBothTrades ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Sees Only Assigned:', results.teacherSeesOnlyAssigned ? '✓ PASS' : '✗ FAIL');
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