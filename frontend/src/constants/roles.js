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
 * The backend stores roles as PRINCIPAL / TEACHER / STUDENT. The frontend uses
 * lower-case route roles. ADMIN is retained only for legacy UI checks; it is
 * never issued by the backend.
 */
export const normalizeRole = (role) => {
  if (!role || typeof role !== 'string') return null;
  switch (role.trim().toUpperCase()) {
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
