// Approved Firestore collections (exact spelling/capitalization), (default) DB.
export const COLLECTIONS = Object.freeze({
  ADMINS: 'admins', PRINCIPALS: 'Principals', TEACHERS: 'Teachers', STUDENTS: 'Students',
  TRADES: 'Trades', HOLIDAYS: 'Holidays', ATTENDANCE: 'attendance_records',
  AUDIT_LOGS: 'audit_logs', LOGIN_ID_REGISTRY: 'login_id_registry',
});
export const PROFILE_COLLECTION_BY_ROLE = Object.freeze({
  admin: COLLECTIONS.ADMINS, principal: COLLECTIONS.PRINCIPALS,
  teacher: COLLECTIONS.TEACHERS, student: COLLECTIONS.STUDENTS,
});
export const profileCollectionForRole = (role) =>
  PROFILE_COLLECTION_BY_ROLE[String(role || '').toLowerCase()] || null;
