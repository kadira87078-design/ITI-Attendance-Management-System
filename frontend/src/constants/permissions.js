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
  'batch.view',
  'batch.create',
  'batch.edit',
  'subject.view',
  'subject.create',
  'subject.edit',
  'subject.delete',
  'assignment.view',
  'assignment.manage',
  'holiday.view',
  'holiday.create',
  'holiday.delete',
  'teacher.view',
  'teacher.create',
  'teacher.edit',
  'teacher.delete',
  'user.enable',
  'request.view',
  'request.approve',
  'request.reject',
  'profile.edit'
];

export const PERMISSIONS = {
  // The backend has no ADMIN role. Kept only so legacy route checks do not
  // break; it is not issued by Firebase Auth.
  admin: MANAGEMENT_PERMISSIONS,
  // PRINCIPAL is the backend's management role (wildcard permissions).
  principal: MANAGEMENT_PERMISSIONS,
  teacher: [
    'dashboard.view',
    'student.view',
    'student.export',
    'trade.view',
    'batch.view',
    'subject.view',
    'holiday.view',
    'request.create',
    'request.view',
    'profile.edit'
  ],
  student: ['dashboard.view', 'student.viewOwn', 'trade.view', 'holiday.view', 'profile.edit']
};

export const canDo = (role, permission) =>
  !!role && (PERMISSIONS[role] || []).includes(permission);
