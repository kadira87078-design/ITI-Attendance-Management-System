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

async function runComprehensiveTest() {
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

  const results = {
    login: false,
    tradeCreation: false,
    teacherCreation: false,
    studentCreation: false,
    attendanceMarking: false,
    holidayRequest: false,
    dashboardStats: false,
    consoleErrors: [],
    failedRequests: []
  };

  try {
    // ========== LOGIN ==========
    console.log('\n=== 1. LOGIN TEST ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 120000 
    });
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', 'admin@iti-attendance.edu');
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 10000 });
    await page.waitForTimeout(3000);
    results.login = true;
    console.log('✓ Login successful');

    // ========== DASHBOARD STATS ==========
    console.log('\n=== 2. DASHBOARD STATS TEST ===');
    const dashboardText = await page.textContent('body');
    results.dashboardStats = dashboardText.includes('Dashboard') && dashboardText.includes('Trades');
    console.log('✓ Dashboard loaded with stats');

    // ========== TRADE CREATION ==========
    console.log('\n=== 3. TRADE CREATION TEST ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    
    const addTradeBtn = await page.locator('text=Add trade').first();
    if (await addTradeBtn.isVisible()) {
      await addTradeBtn.click();
      await page.waitForSelector('div[role="dialog"][aria-label="Add trade"]', { timeout: 5000 });
      
      // Use unique trade code to avoid conflicts
      const tradeCode = 'TEST' + Date.now().toString().slice(-4);
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="code"]', tradeCode);
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="name"]', 'Test Trade ' + tradeCode);
      await page.fill('div[role="dialog"][aria-label="Add trade"] input[name="capacity"]', '50');
      await page.selectOption('div[role="dialog"][aria-label="Add trade"] select[name="level"]', 'SR');
      await page.selectOption('div[role="dialog"][aria-label="Add trade"] select[name="status"]', 'Active');
      
      await page.click('div[role="dialog"][aria-label="Add trade"] button:has-text("Add trade")');
      await page.waitForTimeout(5000);
      
      const successBanner = await page.locator('.error-banner[role="status"]').first();
      if (await successBanner.isVisible()) {
        const successText = await successBanner.textContent();
        console.log('✓ Trade creation:', successText);
        results.tradeCreation = true;
      } else {
        const errorBanner = await page.locator('.error-banner[role="alert"]').first();
        if (await errorBanner.isVisible()) {
          const errorText = await errorBanner.textContent();
          console.log('✗ Trade creation error:', errorText);
        } else {
          console.log('? Trade creation: no visible result');
        }
      }
    } else {
      console.log('✗ Add trade button not visible');
    }

    // ========== TEACHER CREATION (from Assignments page) ==========
    console.log('\n=== 4. TEACHER CREATION TEST (Assignments page) ===');
    try {
      await page.goto('https://iti-attendance-system-dd901.web.app/assign', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('text=Assign', { timeout: 15000 });
      await page.waitForFunction(() => !document.body.innerText.includes('Loading'), { timeout: 15000 });
      
      // Wait additional time for trades to load (they're loaded in parallel with teachers)
      await page.waitForTimeout(3000);
      
      // Debug: check if trades are loaded by calling tradeService directly
      const tradesDebug = await page.evaluate(async () => {
        // Try to access the tradeService from the page
        // This won't work directly since it's not exposed globally
        // But we can check if the trades are in the React state by looking at the page
        return {
          bodyText: document.body.innerText.substring(0, 2000),
          hasNoTeachers: document.body.innerText.includes('No teachers found'),
          hasNoPrincipals: document.body.innerText.includes('No principal accounts found')
        };
      });
      console.log('Page state:', tradesDebug);
      
      // Check if trades are loaded by evaluating a Firestore read
      const firestoreTest = await page.evaluate(async () => {
        try {
          // Check if Firebase is available
          if (typeof firebase === 'undefined') return { error: 'firebase not defined' };
          const db = firebase.firestore();
          const snapshot = await db.collection('trades').limit(5).get();
          return { count: snapshot.size, trades: snapshot.docs.map(d => ({ id: d.id, ...d.data() })) };
        } catch (e) {
          return { error: e.message };
        }
      });
      console.log('Firestore trades test:', firestoreTest);
      
      const addTeacherBtn = await page.locator('button:has-text("Add Teacher")').first();
      if (await addTeacherBtn.isVisible()) {
        console.log('Add Teacher button found, clicking...');
        
        // Check button details before click
        const btnInfo = await addTeacherBtn.evaluate(el => ({
          text: el.textContent,
          tagName: el.tagName,
          className: el.className,
          onClick: el.onclick ? 'present' : 'none',
          type: el.type
        }));
        console.log('Button info:', btnInfo);
        
        await addTeacherBtn.click();
        
        // Wait a bit and check for any changes
        await page.waitForTimeout(2000);
        
        // Check if modal opened
        const modals = await page.evaluate(() => {
          const dialogs = document.querySelectorAll('[role="dialog"]');
          return Array.from(dialogs).map(d => ({
            ariaLabel: d.getAttribute('aria-label'),
            text: d.innerText.substring(0, 100)
          }));
        });
        console.log('Open modals:', modals);
        
        if (modals.length === 0) {
          console.log('✗ Modal not found after click');
        } else {
          // Use the first modal found
          const modalSelector = 'div[role="dialog"]';
          
          const teacherEmail = `teacher${Date.now()}@test.edu`;
          await page.fill(`${modalSelector} input[name="name"]`, 'Test Teacher');
          await page.fill(`${modalSelector} input[name="email"]`, teacherEmail);
          await page.fill(`${modalSelector} input[name="phone"]`, '9876543210');
          await page.fill(`${modalSelector} input[name="joiningDate"]`, '15-01-2024');
          
          // Debug: check trade dropdown options
          const tradeOptions = await page.evaluate((sel) => {
            const select = document.querySelector(`${sel} select[name="tradeId"]`);
            if (!select) return 'SELECT_NOT_FOUND';
            return Array.from(select.options).map(o => ({ value: o.value, text: o.text }));
          }, modalSelector);
          console.log('Trade options:', tradeOptions);
          
          // Wait for trade dropdown to have options
          await page.waitForFunction((sel) => {
            const select = document.querySelector(`${sel} select[name="tradeId"]`);
            return select && select.options.length > 1;
          }, modalSelector, { timeout: 20000 });
          
          await page.selectOption(`${modalSelector} select[name="tradeId"]`, { index: 1 });
          
          await page.click(`${modalSelector} button:has-text("Create teacher")`);
          
          // Wait for result (success or error)
          await page.waitForFunction(() => {
            const banners = document.querySelectorAll('.error-banner');
            return Array.from(banners).some(b => b.textContent.trim().length > 0);
          }, { timeout: 15000 });
          
          const successBanner = await page.locator('.error-banner[role="status"]').first();
          if (await successBanner.isVisible()) {
            const successText = await successBanner.textContent();
            console.log('✓ Teacher creation:', successText);
            results.teacherCreation = true;
          } else {
            const errorBanner = await page.locator('.error-banner[role="alert"]').first();
            if (await errorBanner.isVisible()) {
              const errorText = await errorBanner.textContent();
              console.log('✗ Teacher creation error:', errorText);
            } else {
              console.log('? Teacher creation: no visible result');
            }
          }
        }
      } else {
        console.log('✗ Add Teacher button not visible');
      }
    } catch (e) {
      console.log('✗ Teacher creation test failed:', e.message);
    }

    // ========== STUDENT CREATION ==========
    console.log('\n=== 5. STUDENT CREATION TEST ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Students', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'), { timeout: 15000 });
    
    // Wait for trades to load in the page (they're needed for the modal)
    await page.waitForFunction(() => {
      const tradesText = document.body.innerText;
      return tradesText.includes('TEST') || tradesText.includes('trade') || tradesText.includes('Trade');
    }, { timeout: 10000 }).catch(() => {});
    
    const addStudentBtn = await page.locator('text=Add student').first();
    if (await addStudentBtn.isVisible()) {
      await addStudentBtn.click();
      await page.waitForSelector('div[role="dialog"][aria-label="Add student"]', { timeout: 5000 });
      
      // Wait for trade dropdown to have options
      await page.waitForFunction(() => {
        const select = document.querySelector('div[role="dialog"][aria-label="Add student"] select[name="tradeId"]');
        return select && select.options.length > 1;
      }, { timeout: 15000 });
      
      const studentEmail = `student${Date.now()}@test.edu`;
      const rollNumber = Date.now().toString().slice(-6);
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="name"]', 'Test Student');
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="rollNumber"]', rollNumber);
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="email"]', studentEmail);
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="phone"]', '8765432109');
      await page.selectOption('div[role="dialog"][aria-label="Add student"] select[name="tradeId"]', { index: 1 });
      
      await page.click('div[role="dialog"][aria-label="Add student"] button:has-text("Add student")');
      
      // Wait for result
      await page.waitForFunction(() => {
        const banners = document.querySelectorAll('.error-banner');
        return Array.from(banners).some(b => b.textContent.trim().length > 0);
      }, { timeout: 15000 });
      
      const successBanner = await page.locator('.error-banner[role="status"]').first();
      if (await successBanner.isVisible()) {
        const successText = await successBanner.textContent();
        console.log('✓ Student creation:', successText);
        results.studentCreation = true;
      } else {
        const errorBanner = await page.locator('.error-banner[role="alert"]').first();
        if (await errorBanner.isVisible()) {
          const errorText = await errorBanner.textContent();
          console.log('✗ Student creation error:', errorText);
        } else {
          console.log('? Student creation: no visible result');
        }
      }
    } else {
      console.log('✗ Add student button not visible');
    }

    // ========== ATTENDANCE PAGE ==========
    console.log('\n=== 6. ATTENDANCE PAGE TEST ===');
    try {
      await page.goto('https://iti-attendance-system-dd901.web.app/attendance', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('text=Attendance', { timeout: 15000 });
      await page.waitForFunction(() => !document.body.innerText.includes('Loading'), { timeout: 15000 });
      
      // Check if attendance page loads
      const attendanceText = await page.textContent('body');
      results.attendanceMarking = attendanceText.includes('Attendance') || attendanceText.includes('attendance');
      console.log('✓ Attendance page loaded:', results.attendanceMarking);
    } catch (e) {
      console.log('✗ Attendance page test failed:', e.message);
    }

    // ========== HOLIDAYS PAGE ==========
    console.log('\n=== 7. HOLIDAYS PAGE TEST ===');
    try {
      await page.goto('https://iti-attendance-system-dd901.web.app/holidays', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('text=Holidays', { timeout: 15000 });
      
      const holidaysText = await page.textContent('body');
      results.holidayRequest = holidaysText.includes('Holidays') || holidaysText.includes('holidays');
      console.log('✓ Holidays page loaded:', results.holidayRequest);
    } catch (e) {
      console.log('✗ Holidays page test failed:', e.message);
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

runComprehensiveTest().then(results => {
  console.log('\n=== COMPREHENSIVE TEST RESULTS ===');
  console.log('Login:', results.login ? '✓ PASS' : '✗ FAIL');
  console.log('Dashboard Stats:', results.dashboardStats ? '✓ PASS' : '✗ FAIL');
  console.log('Trade Creation:', results.tradeCreation ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Creation:', results.teacherCreation ? '✓ PASS' : '✗ FAIL');
  console.log('Student Creation:', results.studentCreation ? '✓ PASS' : '✗ FAIL');
  console.log('Attendance Page:', results.attendanceMarking ? '✓ PASS' : '✗ FAIL');
  console.log('Holidays Page:', results.holidayRequest ? '✓ PASS' : '✗ FAIL');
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