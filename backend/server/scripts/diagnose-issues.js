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

async function diagnoseIssues() {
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
    
    // Check for error
    if (studentsPageContent.includes('Something went wrong')) {
      console.log('✗ ERROR: "Something went wrong" displayed');
    } else {
      console.log('✓ Students page loaded without error message');
    }
    
    // Check for Add student button
    const addStudentBtn = await page.locator('text=Add student').first();
    const isAddVisible = await addStudentBtn.isVisible().catch(() => false);
    console.log('Add student button visible:', isAddVisible);
    
    // Check for Import Students link
    const importStudentsLink = await page.locator('text=Import Students').first();
    const isImportVisible = await importStudentsLink.isVisible().catch(() => false);
    console.log('Import Students link visible:', isImportVisible);

    // Check console errors during students page load
    console.log('Console errors so far:', consoleErrors.length);
    consoleErrors.forEach(e => console.log('  -', e));

    // ========== CHECK TEACHER ACCOUNTS ==========
    console.log('\n=== CHECKING TEACHER ACCOUNTS IN FIRESTORE ===');
    const teachersSnap = await admin.firestore().collection('teachers').get();
    console.log('Teachers in Firestore:', teachersSnap.size);
    for (const doc of teachersSnap.docs) {
      const data = doc.data();
      console.log('  Teacher:', doc.id, data.name, data.email, 'tradeId:', data.tradeId, 'trades:', data.trades);
    }

    // Check assignments collection
    const assignmentsSnap = await admin.firestore().collection('teacher_assignments').get();
    console.log('Teacher assignments:', assignmentsSnap.size);
    for (const doc of assignmentsSnap.docs) {
      const data = doc.data();
      console.log('  Assignment:', doc.id, 'teacherId:', data.teacherId, 'tradeId:', data.tradeId, 'status:', data.status);
    }

    // Check if any teacher has password set
    for (const doc of teachersSnap.docs) {
      try {
        const userRecord = await auth.getUser(doc.id);
        console.log('  Teacher UID:', doc.id, 'Email:', userRecord.email, 'Email verified:', userRecord.emailVerified);
      } catch (e) {
        console.log('  Teacher UID:', doc.id, 'No Auth user found');
      }
    }

  } catch (e) {
    console.error('Diagnosis error:', e.message);
  } finally {
    await browser.close();
  }
}

diagnoseIssues().catch(e => {
  console.error('Test failed:', e);
  process.exit(1);
});