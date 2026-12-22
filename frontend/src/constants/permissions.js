const MANAGEMENT_PERMISSIONS = [
  'dashboard.view',
  'student.view',
  'student.create',
  'student.edit',
  'student.delete',
  'student.assign',
  'trade.view',
  'trade.create',
  'trade.edit',
  'trade.delete',
  'trade.permanentDelete',
  'assign.view',
  'assign.manage',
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
  'attendance.create',
  'profile.edit'
];

export const PERMISSIONS = {
  // ADMIN is the highest role: full management including account creation,
  // credential exports and password resets.
  admin: [
    ...MANAGEMENT_PERMISSIONS,
    'principal.manage',
    'account.create',
    'credentials.export',
    'password.reset'
    // NOTE: no 'audit.view' / 'database.view' — both surfaces removed for
    // every role (backend denies all; audit_logs client reads denied).
  ],
  // PRINCIPAL is read-only management: view/download/report access only.
  // The backend independently enforces this (write handlers require ADMIN).
  principal: [
    'dashboard.view',
    'student.view',
    'teacher.view',
    'trade.view',
    'assign.view',
    'holiday.view',
    'request.view',
    // Sole holiday-request approver (narrow exception to read-only; backend
    // and rules enforce PRINCIPAL-only decisions, ADMIN excluded).
    'request.approve',
    'request.reject',
    // Credential sheets (teacher + student) for trades; backend enforces
    // ADMIN/PRINCIPAL and audits every export.
    'credentials.export',
    // NOTE: no 'audit.view' / 'database.view' — both surfaces removed for
    // every role (backend denies all; audit_logs client reads denied).
    'profile.edit'
  ],
  teacher: [
    'dashboard.view',
    'student.view',
    'trade.view',
    'holiday.view',
    'attendance.create',
    'request.create',
    'request.view',
    'profile.edit'
  ],
  // Fixes E/F: STUDENT accounts are read-only for their own profile and
  // contact details (backend updateOwnProfile rejects every field), so they
  // no longer hold profile.edit.
  student: ['dashboard.view', 'student.viewOwn', 'trade.view', 'holiday.view', 'request.create', 'request.view']
};

export const canDo = (role, permission) =>
  !!role && (PERMISSIONS[role] || []).includes(permission);
