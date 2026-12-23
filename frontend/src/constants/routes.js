export const ROUTES = {
  LOGIN: '/login',
  FORGOT_PASSWORD: '/forgot-password',
  DASHBOARD: '/dashboard',
  STUDENTS: '/students',
  STUDENT_DETAIL: (id) => `/students/${id}`,
  IMPORT_STUDENTS: '/import-students',
  TRADES: '/trades',
  TRADE_DETAIL: (code) => `/trades/${code}`,
  HOLIDAYS: '/holidays',
  TEACHERS: '/teachers',
  REQUESTS: '/requests',
  PROFILE: '/profile'
};
