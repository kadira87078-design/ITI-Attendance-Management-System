import { callFunction } from './api';

/**
 * Downloads the credential sheet for one trade via the backend
 * exportTradeCredentials endpoint (ADMIN/PRINCIPAL only, enforced
 * server-side). Rows contain the Login ID and the configured initial
 * password policy - never retrieved plaintext passwords (Firebase Auth
 * passwords cannot be read back).
 */
export async function downloadTradeCredentials(kind, tradeCode) {
  const data = await callFunction('exportTradeCredentials', { kind, tradeId: tradeCode });
  const rows = data.rows || [];
  const XLSX = await import('xlsx');
  const isTeacher = kind === 'teacher';
  const headers = isTeacher
    ? ['Teacher Name', 'Teacher ID', 'Trade', 'Batch', 'Login ID', 'Initial Password']
    : ['Student Name', 'Roll Number', 'Trade', 'Batch', 'Login ID', 'Initial Password'];
  const body = rows.map((r) =>
    isTeacher
      ? [r.teacherName || '', r.teacherId || '', r.trade || '', r.batch || '', r.loginId || '', r.passwordPolicy || '']
      : [r.studentName || '', r.rollNumber || '', r.trade || '', r.batch || '', r.loginId || '', r.passwordPolicy || '']
  );
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...body]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, isTeacher ? 'Teacher Credentials' : 'Student Credentials');
  XLSX.writeFile(workbook, `${isTeacher ? 'Teacher' : 'Student'}Credentials_${tradeCode}.xlsx`);
  return rows.length;
}
