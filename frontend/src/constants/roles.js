export const ROLES = {
  ADMIN: 'admin',
  PRINCIPAL: 'principal',
  TEACHER: 'teacher',
  STUDENT: 'student'
};

export const ROLE_LABEL = {
  admin: 'Admin',
  principal: 'Principal',
  teacher: 'Teacher',
  student: 'Student'
};

/**
 * The backend stores roles as ADMIN / PRINCIPAL / TEACHER / STUDENT. The
 * frontend uses lower-case route roles. ADMIN is the highest role;
 * PRINCIPAL is read-only management (enforced again on the backend).
 */
export const normalizeRole = (role) => {
  if (!role || typeof role !== 'string') return null;
  switch (role.trim().toUpperCase()) {
    case 'ADMIN':
      return 'admin';
    case 'PRINCIPAL':
      return 'principal';
    case 'TEACHER':
      return 'teacher';
    case 'STUDENT':
      return 'student';
    default:
      return null;
  }
};

export const toBackendRole = (role) => {
  switch (role) {
    case 'admin':
      return 'ADMIN';
    case 'principal':
      return 'PRINCIPAL';
    case 'teacher':
      return 'TEACHER';
    case 'student':
      return 'STUDENT';
    default:
      return null;
  }
};
