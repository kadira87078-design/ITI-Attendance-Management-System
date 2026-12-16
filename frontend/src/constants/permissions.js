const MANAGEMENT_PERMISSIONS = [
  'dashboard.view',
  'student.view',
  'student.create',
  'student.edit',
  'student.delete',
  'student.export',
  'trade.view',
  'trade.create',
  'trade.edit',
  'trade.delete',
  'trade.permanentDelete',
  'batch.view',
  'batch.create',
  'batch.edit',
  'batch.permanentDelete',
  'assignment.view',
  'assignment.manage',
  'holiday.view',
  'holiday.create',
  'holiday.delete',
  'teacher.view',
  'teacher.create',
  'teacher.edit',
  'teacher.delete',
  'teacher.permanentDelete',
  'user.enable',
  'request.view',
  'profile.edit'
];

export const PERMISSIONS = {
  // ADMIN is the highest role: full management including account creation,
  // credential exports, password resets and audit viewing.
  admin: [
    ...MANAGEMENT_PERMISSIONS,
    'principal.manage',
    'account.create',
    'credentials.export',
    'password.reset'
    // NOTE: no 'audit.view' / 'database.view' — Audit Logs and Database
    // Live View are PRINCIPAL-only surfaces now (backend + rules agree).
  ],
  // PRINCIPAL is read-only management: view/download/report access only.
  // The backend independently enforces this (write handlers require ADMIN).
  principal: [
    'dashboard.view',
    'student.view',
    'student.export',
    'teacher.view',
    'trade.view',
    'batch.view',
    'assignment.view',
    'holiday.view',
    'request.view',
    // Sole holiday-request approver (narrow exception to read-only; backend
    // and rules enforce PRINCIPAL-only decisions, ADMIN excluded).
    'request.approve',
    'request.reject',
    'audit.view',
    'database.view',
    'profile.edit'
  ],
  teacher: [
    'dashboard.view',
    'student.view',
    'student.export',
    'trade.view',
    'batch.view',
    'holiday.view',
    'request.create',
    'request.view',
    'profile.edit'
  ],
  student: ['dashboard.view', 'student.viewOwn', 'trade.view', 'holiday.view', 'request.create', 'request.view', 'profile.edit']
};

export const canDo = (role, permission) =>
  !!role && (PERMISSIONS[role] || []).includes(permission);
