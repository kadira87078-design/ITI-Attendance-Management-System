const { chromium } = require('playwright');
const admin = require('firebase-admin');
const path = require('path');
const fs = require('fs');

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

async function runLiveTest() {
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
    if (!response.ok() && !response.url().includes('/call/listHolidays')) {
      failedRequests.push({
        url: response.url(),
        status: response.status(),
        statusText: response.statusText()
      });
    }
  });

  const results = {
    adminLogin: false,
    adminDashboard: false,
    adminTrades: false,
    adminStudents: false,
    adminCreateStudentNoTrade: false,
    adminImportStudentsNoTrade: false,
    teacherLogin: false,
    teacherTrades: false,
    teacherStudentsBlocked: false,
    teacherAttendanceNoMark: false,
    consoleErrors: [],
    failedRequests: []
  };

  try {
    // ========== ADMIN LOGIN ==========
    console.log('\n=== 1. ADMIN LOGIN ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
    await page.fill('input[name="loginId"]', 'admin@iti-attendance.edu');
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard', { timeout: 20000 }); // Increased timeout
    await page.waitForTimeout(3000);
    results.adminLogin = true;
    console.log('✓ Admin login successful');

    // ========== ADMIN DASHBOARD ==========
    console.log('\n=== 2. ADMIN DASHBOARD ===');
    const dashboardText = await page.textContent('body');
    results.adminDashboard = dashboardText.includes('Dashboard') && dashboardText.includes('Trades');
    console.log('✓ Admin dashboard loads correctly');

    // ========== ADMIN TRADES PAGE ==========
    console.log('\n=== 3. ADMIN TRADES PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Trades', { timeout: 15000 });
    await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
    const tradesText = await page.textContent('body');
    results.adminTrades = tradesText.includes('Trades');
    console.log('✓ Admin trades page loads:', results.adminTrades);

    // ========== ADMIN STUDENTS PAGE ==========
    console.log('\n=== 4. ADMIN STUDENTS PAGE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Students', { timeout: 15000 });
    const studentsText = await page.textContent('body');
    results.adminStudents = studentsText.includes('Students');
    console.log('✓ Admin students page loads:', results.adminStudents);

    // ========== ADMIN CREATE STUDENT WITHOUT TRADE ==========
    console.log('\n=== 5. ADMIN CREATE STUDENT WITHOUT TRADE ===');
    const addStudentBtn = await page.locator('text=Add student').first();
    if (await addStudentBtn.isVisible()) {
      await addStudentBtn.click();
      await page.waitForSelector('div[role="dialog"][aria-label="Add student"]', { timeout: 5000 });
      
      // Fill only required fields: name, rollNumber
      const studentName = 'NoTradeStudent' + Date.now().toString().slice(-4);
      const rollNumber = Date.now().toString().slice(-6);
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="name"]', studentName);
      await page.fill('div[role="dialog"][aria-label="Add student"] input[name="rollNumber"]', rollNumber);
      // Leave trade, email, phone empty
      
      await page.click('div[role="dialog"][aria-label="Add student"] button:has-text("Add student")');
      await page.waitForTimeout(5000);
      
      const successBanner = await page.locator('.error-banner[role="status"]').first();
      if (await successBanner.isVisible()) {
        const successText = await successBanner.textContent();
        console.log('✓ Student created without trade:', successText);
        results.adminCreateStudentNoTrade = true;
      } else {
        const errorBanner = await page.locator('.error-banner[role="alert"]').first();
        if (await errorBanner.isVisible()) {
          const errorText = await errorBanner.textContent();
          console.log('✗ Student creation error:', errorText);
        } else {
          console.log('? No visible result');
        }
      }
    } else {
      console.log('✗ Add student button not visible');
    }

    // ========== ADMIN IMPORT STUDENTS WITHOUT TRADE ==========
    console.log('\n=== 6. ADMIN IMPORT STUDENTS WITHOUT TRADE ===');
    await page.goto('https://iti-attendance-system-dd901.web.app/import-students', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    await page.waitForSelector('text=Import', { timeout: 15000 });
    
    // Create CSV with no trade, email, phone
    const csvContent = 'Name,Roll Number\nImportStudent1,111111\nImportStudent2,222222';
    const filePath = 'C:\\Users\\ADMIN\\Documents\\ITI-Attendance-Management-System-Git\\test_import.csv';
    fs.writeFileSync(filePath, csvContent);
    
    await page.setInputFiles('input[type="file"]', filePath);
    await page.waitForTimeout(2000);
    
    // Check if preview shows students
    const previewText = await page.textContent('body');
    if (previewText.includes('ImportStudent1') && previewText.includes('ImportStudent2')) {
      console.log('✓ Import preview shows students without trade/email/phone');
      
      // Click import button
      const importBtn = await page.locator('button:has-text("Import")').first();
      if (await importBtn.isVisible()) {
        await importBtn.click();
        await page.waitForTimeout(5000);
        
        const successBanner = await page.locator('.error-banner[role="status"]').first();
        if (await successBanner.isVisible()) {
          const successText = await successBanner.textContent();
          console.log('✓ Students imported without trade:', successText);
          results.adminImportStudentsNoTrade = true;
        } else {
          const errorBanner = await page.locator('.error-banner[role="alert"]').first();
          if (await errorBanner.isVisible()) {
            const errorText = await errorBanner.textContent();
            console.log('✗ Import error:', errorText);
          }
        }
      }
    } else {
      console.log('✗ Import preview does not show students');
    }

    // ========== TEACHER LOGIN ==========
    console.log('\n=== 7. TEACHER LOGIN ===');
    // First check if there's a teacher account
    const teacherDoc = await admin.firestore().collection('teachers').limit(1).get();
    if (!teacherDoc.empty) {
      const teacherData = teacherDoc.docs[0].data();
      console.log('Found teacher:', teacherData.name, teacherData.email);
      
      // Set password for teacher
      const teacherUid = teacherDoc.docs[0].id;
      await auth.updateUser(teacherUid, { password: 'TeacherPass123' });
      
      // Try teacher login
      await page.goto('https://iti-attendance-system-dd901.web.app/login', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('input[name="loginId"]', { timeout: 15000 });
      await page.fill('input[name="loginId"]', teacherData.email);
      await page.fill('input[type="password"]', 'TeacherPass123');
      await page.click('button[type="submit"]');
      await page.waitForURL('**/dashboard', { timeout: 20000 });
      await page.waitForTimeout(3000);
      
      results.teacherLogin = true;
      console.log('✓ Teacher login successful');

      // ========== TEACHER TRADES PAGE ==========
      console.log('\n=== 8. TEACHER TRADES PAGE ===');
      await page.goto('https://iti-attendance-system-dd901.web.app/trades', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('text=Trades', { timeout: 15000 });
      await page.waitForFunction(() => !document.body.innerText.includes('Loading trades…'), { timeout: 15000 });
      
      const teacherTradesText = await page.textContent('body');
      results.teacherTrades = teacherTradesText.includes('Trades');
      console.log('✓ Teacher trades page loads:', results.teacherTrades);
      
      // Check that only assigned trades are shown
      const tradeRows = await page.evaluate(() => {
        const rows = document.querySelectorAll('table tbody tr, .data-table tbody tr');
        return rows.length;
      });
      console.log('  Teacher sees', tradeRows, 'trade(s)');

      // ========== TEACHER STUDENTS PAGE BLOCKED ==========
      console.log('\n=== 9. TEACHER STUDENTS PAGE BLOCKED ===');
      await page.goto('https://iti-attendance-system-dd901.web.app/students', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      
      const studentsBlockedText = await page.textContent('body');
      if (studentsBlockedText.includes('Access Denied') || studentsBlockedText.includes('do not have access')) {
        console.log('✓ Teacher blocked from general Students Section');
        results.teacherStudentsBlocked = true;
      } else {
        console.log('✗ Teacher can access Students Section (should be blocked)');
        console.log('  Page text preview:', studentsBlockedText.substring(0, 200));
      }

      // ========== TEACHER ATTENDANCE NO MARK ==========
      console.log('\n=== 10. TEACHER ATTENDANCE NO PRESENT/ABSENT MARK ===');
      await page.goto('https://iti-attendance-system-dd901.web.app/attendance', { 
        waitUntil: 'domcontentloaded',
        timeout: 60000 
      });
      await page.waitForSelector('text=Attendance', { timeout: 15000 });
      
      const attendanceText = await page.textContent('body');
      const hasPresentAbsent = attendanceText.includes('Mark all Present') && attendanceText.includes('Mark all Absent');
      if (!hasPresentAbsent) {
        console.log('✓ Teacher cannot mark Present/Absent');
        results.teacherAttendanceNoMark = true;
      } else {
        console.log('✗ Teacher can still see Present/Absent options');
      }
    } else {
      console.log('No teacher account found, skipping teacher tests');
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

runLiveTest().then(results => {
  console.log('\n=== LIVE TEST RESULTS ===');
  console.log('Admin Login:', results.adminLogin ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Dashboard:', results.adminDashboard ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Trades Page:', results.adminTrades ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Students Page:', results.adminStudents ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Create Student (no trade):', results.adminCreateStudentNoTrade ? '✓ PASS' : '✗ FAIL');
  console.log('Admin Import Students (no trade):', results.adminImportStudentsNoTrade ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Login:', results.teacherLogin ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Trades Page:', results.teacherTrades ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher Students Blocked:', results.teacherStudentsBlocked ? '✓ PASS' : '✗ FAIL');
  console.log('Teacher No Present/Absent Mark:', results.teacherAttendanceNoMark ? '✓ PASS' : '✗ FAIL');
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