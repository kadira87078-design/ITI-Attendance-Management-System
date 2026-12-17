import { callFunction, fromBackendStatus, toBackendStatus } from './api';
import { fetchAllPages } from './studentPaging';
import { BACKEND_API_URL } from '../firebase/config';
import { authService } from '../features/auth/services/authService';

export const mapStudent = (student) => ({
  // Student document ID is now studentKey (studentname_rollnumber); the
  // Firebase Auth UID stays in `uid`/`authUid` (users/{uid} unchanged).
  id: student.studentDocId || student.studentKey || student.id || student.uid,
  studentDocId:
    student.studentDocId || student.studentKey || student.id || student.uid,
  studentKey: student.studentKey || student.studentDocId || student.id || student.uid,
  uid: student.uid,
  authUid: student.uid,
  name: student.name || '',
  email: student.email || '',
  loginId: student.loginId || '',
  username: student.username || '',
  roll: student.rollNumber || '',
  rollNumber: student.rollNumber || '',
  tradeId: student.tradeId || '',
  tradeCode: student.tradeId || '',
  batchId: student.batchId || '',
  batch: student.batchId || '',
  status: fromBackendStatus(student.status),
  backendStatus: student.status,
  deviceUserId: student.deviceUserId || '',
  phone: student.phone || '',
  address: student.address || '',
  dateOfBirth: student.dateOfBirth || '',
  admissionDate: student.admissionDate || '',
  parentGuardianName: student.parentGuardianName || '',
  parentGuardianPhone: student.parentGuardianPhone || ''
});

const clean = (value) => String(value || '').trim();

export const studentService = {
  async getStudents(filters = {}) {
    // Explicit paging from the caller is honored as a single page; otherwise
    // fetch EVERY page (backend default page is only 50) so rosters of
    // 400+ students are never silently truncated. Filters (trade/batch/
    // status) and backend role scoping are preserved on each request.
    if (Number.isInteger(filters.page) || Number.isInteger(filters.pageSize)) {
      const data = await callFunction('listStudents', filters);
      return (data.students || []).map(mapStudent);
    }
    const students = await fetchAllPages((page, pageSize) =>
      callFunction('listStudents', { ...filters, page, pageSize })
    );
    return students.map(mapStudent);
  },

  async getStudentById(id) {
    const data = await callFunction('getStudent', { studentUid: id });
    return mapStudent(data);
  },

  async getStudentByRoll(roll) {
    const target = clean(roll).toLowerCase();
    if (!target) return null;
    const students = await this.getStudents();
    return students.find((s) => s.roll.toLowerCase() === target) || null;
  },

  async createStudent(data) {
    const rollUpper = clean(data.rollNumber).toUpperCase();
    const tradeUpper = clean(data.tradeId).toUpperCase();
    // Login ID is ROLL+TRADE@LMIT; the Auth email is a synthetic unique
    // address derived from both. Explicitly supplied credentials (legacy
    // API callers) still win; otherwise the fixed initial policy applies.
    const useSynthetic = !clean(data.email) || !clean(data.password);
    const payload = {
      name: clean(data.name),
      tradeId: clean(data.tradeId),
      batchId: clean(data.batchId),
      rollNumber: rollUpper,
      email: useSynthetic ? `${rollUpper}${tradeUpper}@lmit.edu` : clean(data.email),
      username: clean(data.username).toLowerCase(),
      password: useSynthetic ? 'students' : clean(data.password),
      confirmPassword: useSynthetic ? 'students' : clean(data.confirmPassword),
      status: toBackendStatus(data.status || 'Active')
    };
    if (data.deviceUserId) payload.deviceUserId = clean(data.deviceUserId);
    // Simplified creation: personal optionals (username/phone/address/DOB/
    // admission/parent-guardian) are no longer collected or sent.

    const result = await callFunction('createStudent', payload);

    let profileWarning = '';
    try {
      await authService.ensureUserProfile({
        uid: result.uid,
        name: result.name,
        email: result.email,
        role: 'STUDENT',
        status: result.status || 'ACTIVE'
      });
    } catch (err) {
      profileWarning =
        err.message ||
        'The student was created, but their users profile could not be provisioned.';
    }

    return {
      ...mapStudent(result),
      notice: result.notice,
      profileWarning
    };
  },

  async updateStudent(id, data) {
    const payload = { studentUid: id };
    if (data.tradeId) payload.tradeId = clean(data.tradeId);
    if (data.batchId) payload.batchId = clean(data.batchId);
    if (data.rollNumber) payload.rollNumber = clean(data.rollNumber).toUpperCase();
    if (data.status) payload.status = toBackendStatus(data.status);
    if (data.deviceUserId !== undefined) payload.deviceUserId = clean(data.deviceUserId);

    const result = await callFunction('updateStudent', payload);

    let warning = '';
    if (payload.status) {
      try {
        await callFunction('enableDisableUser', {
          userUid: result.uid || id,
          status: payload.status,
          enable: payload.status === 'ACTIVE'
        });
      } catch (err) {
        warning = err.message || 'Status saved, but the sign-in account was not updated.';
      }
    }

    return {
      ...mapStudent({ ...result, email: data.email, name: data.name }),
      notice: result.notice,
      warning
    };
  },

  async setStatus(id, status) {
    const backendStatus = toBackendStatus(status);
    return callFunction('enableDisableUser', {
      userUid: id,
      status: backendStatus,
      enable: backendStatus === 'ACTIVE'
    });
  },

  async deleteStudent(id, rollNumber) {
    return callFunction('permanentDeleteStudent', {
      studentUid: id,
      ...(rollNumber ? { rollNumber } : {}),
    });
  },

  // Manual trade assignment for an unassigned student (ADMIN only).
  async assignStudentToTrade(id, tradeId, batchId) {
    return callFunction('assignStudentToTrade', { studentUid: id, tradeId, batchId });
  },

  // Return an assigned student to the unassigned section (ADMIN only).
  async unassignStudent(id) {
    return callFunction('unassignStudent', { studentUid: id });
  },

  // Bulk roll-range assignment preview/confirm (ADMIN only).
  async previewBulkAssignByRollRange({ tradeId, batchId, startRoll, endRoll }) {
    return callFunction('previewBulkAssignByRollRange', { tradeId, batchId, startRoll, endRoll });
  },

  async assignStudentsByRollRange({ tradeId, batchId, startRoll, endRoll }) {
    return callFunction('assignStudentsByRollRange', { tradeId, batchId, startRoll, endRoll });
  },

  // Bulk import provisions Auth accounts, so it can only run through the
  // trusted backend (same transport as other privileged operations).
  // `students` rows are pre-validated by the import UI; the backend
  // re-validates everything and returns per-row results.
  async importStudents(students, mode = 'create') {
    if (!BACKEND_API_URL) {
      const err = new Error(
        'Bulk import requires the trusted backend service. Configure VITE_BACKEND_API_URL.'
      );
      err.code = 'failed-precondition';
      throw err;
    }
    return callFunction('importStudents', {
      students,
      ...(mode === 'upsert' ? { mode } : {}),
    });
  },

  // Teacher-to-Principal student addition workflow (trusted backend).
  // Submission never creates an Auth account; provisioning happens only
  // when a Principal approves via approveStudentAdditionRequest.
  async listStudentAdditionRequests(status) {
    const data = await callFunction(
      'listStudentAdditionRequests',
      status ? { status } : {}
    );
    return data.requests || [];
  },

  async submitStudentAdditionRequest(data) {
    return callFunction('studentAdditionRequest', {
      studentName: clean(data.studentName),
      studentRollNumber: clean(data.studentRollNumber).toUpperCase(),
      tradeId: clean(data.tradeId),
      batchId: clean(data.batchId),
      ...(data.teacherUid ? { teacherUid: clean(data.teacherUid) } : {}),
      ...(data.username ? { username: clean(data.username).toLowerCase() } : {}),
      ...(data.phone ? { phone: clean(data.phone) } : {}),
      ...(data.address ? { address: clean(data.address) } : {}),
      ...(data.dateOfBirth ? { dateOfBirth: clean(data.dateOfBirth) } : {}),
      ...(data.admissionDate ? { admissionDate: clean(data.admissionDate) } : {}),
      ...(data.parentGuardianName
        ? { parentGuardianName: clean(data.parentGuardianName) }
        : {}),
      ...(data.parentGuardianPhone
        ? { parentGuardianPhone: clean(data.parentGuardianPhone) }
        : {})
    });
  },

  async approveStudentAdditionRequest(requestId) {
    return callFunction('approveStudentAdditionRequest', { requestId });
  },

  async rejectStudentAdditionRequest(requestId, remark) {
    return callFunction('rejectStudentAdditionRequest', {
      requestId,
      ...(remark ? { remark: clean(remark) } : {})
    });
  }
};
