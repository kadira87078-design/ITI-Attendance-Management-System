import { callFunction, fromBackendStatus, toBackendStatus } from './api';
import { BACKEND_API_URL } from '../firebase/config';
import { authService } from '../features/auth/services/authService';

export const mapStudent = (student) => ({
  id: student.uid,
  uid: student.uid,
  name: student.name || '',
  email: student.email || '',
  roll: student.rollNumber || '',
  rollNumber: student.rollNumber || '',
  tradeId: student.tradeId || '',
  tradeCode: student.tradeId || '',
  batchId: student.batchId || '',
  batch: student.batchId || '',
  status: fromBackendStatus(student.status),
  backendStatus: student.status,
  deviceUserId: student.deviceUserId || ''
});

const clean = (value) => String(value || '').trim();

export const studentService = {
  async getStudents(filters = {}) {
    const data = await callFunction('listStudents', filters);
    return (data.students || []).map(mapStudent);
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
    const payload = {
      name: clean(data.name),
      tradeId: clean(data.tradeId),
      batchId: clean(data.batchId),
      rollNumber: clean(data.rollNumber).toUpperCase(),
      status: toBackendStatus(data.status || 'Active')
    };
    if (data.deviceUserId) payload.deviceUserId = clean(data.deviceUserId);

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
          userUid: id,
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

  async deleteStudent(id) {
    return callFunction('softDeleteStudent', { studentUid: id });
  },

  // Bulk import provisions Auth accounts, so it can only run through the
  // trusted backend (same transport as other privileged operations).
  // `students` rows are pre-validated by the import UI; the backend
  // re-validates everything and returns per-row results.
  async importStudents(students) {
    if (!BACKEND_API_URL) {
      const err = new Error(
        'Bulk import requires the trusted backend service. Configure VITE_BACKEND_API_URL.'
      );
      err.code = 'failed-precondition';
      throw err;
    }
    return callFunction('importStudents', { students });
  }
};
