import { callFunction, fromBackendStatus, toBackendStatus } from './api';
import { authService } from '../features/auth/services/authService';

export const mapTeacher = (teacher) => ({
  id: teacher.uid,
  uid: teacher.uid,
  teacherId: teacher.teacherId || '',
  joiningYear: teacher.joiningYear || null,
  loginId: teacher.loginId || '',
  name: teacher.name || '',
  email: teacher.email || '',
  username: teacher.username || teacher.email || '',
  phone: teacher.phone || '',
  address: teacher.address || '',
  joiningDate: teacher.joiningDate || '',
  designation: teacher.designation || '',
  tradeId: teacher.tradeId || '',
  batchId: teacher.batchId || '',
  trades: teacher.tradeId ? [teacher.tradeId] : [],
  status: fromBackendStatus(teacher.status),
  backendStatus: teacher.status
});

const clean = (value) => String(value || '').trim();

const assignInitialScope = async (uid, tradeId, batchId) => {
  const warnings = [];
  if (tradeId) {
    try {
      await callFunction('assignTeacherToTrade', { teacherUid: uid, tradeId });
    } catch (err) {
      if (err.code !== 'already-exists') warnings.push(err.message);
    }
  }
  if (batchId) {
    try {
      await callFunction('assignTeacherToBatch', { teacherUid: uid, batchId });
    } catch (err) {
      if (err.code !== 'already-exists') warnings.push(err.message);
    }
  }
  return warnings.filter(Boolean);
};

export const teacherService = {
  async getTeachers(status) {
    const data = await callFunction(
      'listTeachers',
      status ? { status: toBackendStatus(status) } : {}
    );
    return (data.teachers || []).map(mapTeacher);
  },

  async getTeacherById(id) {
    const data = await callFunction('listTeachers', {});
    const found = (data.teachers || []).find((t) => t.uid === id);
    return found ? mapTeacher(found) : null;
  },

  async getTeacherByUsername(username) {
    const target = clean(username).toLowerCase();
    const teachers = await this.getTeachers();
    return (
      teachers.find((t) => (t.username || '').toLowerCase() === target) ||
      teachers.find((t) => t.email.toLowerCase() === target) ||
      null
    );
  },

  async createTeacher(data) {
    const payload = {
      name: clean(data.name),
      status: toBackendStatus(data.status || 'Active')
    };
    if (data.tradeId) payload.tradeId = clean(data.tradeId);
    if (data.batchId) payload.batchId = clean(data.batchId);
    if (data.teacherId) payload.teacherId = clean(data.teacherId);
    if (data.joiningYear) payload.joiningYear = clean(data.joiningYear);
    // Login ID is TRADE@JOINING_YEAR; the Auth email is a synthetic unique
    // address derived from both (never shown as the Login ID).
    const tradeCode = clean(data.tradeId).toUpperCase();
    const joiningYear = clean(data.joiningYear);
    if (tradeCode && joiningYear) {
      payload.email = `${tradeCode.toLowerCase()}${joiningYear}@lmit.edu`;
      payload.password = 'teacher';
      payload.confirmPassword = 'teacher';
    }
    for (const field of ['username', 'phone', 'address', 'joiningDate', 'designation']) {
      if (data[field]) {
        payload[field] =
          field === 'username' ? clean(data[field]).toLowerCase() : clean(data[field]);
      }
    }

    const result = await callFunction('createTeacher', payload);

    let profileWarning = '';
    try {
      await authService.ensureUserProfile({
        uid: result.uid,
        name: result.name,
        email: result.email,
        role: 'TEACHER',
        status: result.status || 'ACTIVE'
      });
    } catch (err) {
      profileWarning =
        err.message || 'Teacher created, but the users profile could not be provisioned.';
    }

    const assignmentWarnings = await assignInitialScope(
      result.uid,
      payload.tradeId,
      payload.batchId
    );

    return {
      ...mapTeacher({ ...result, tradeId: payload.tradeId, batchId: payload.batchId }),
      notice: result.notice,
      profileWarning,
      assignmentWarning: assignmentWarnings.join(' ')
    };
  },

  async updateTeacher(id, data) {
    const current = await this.getTeacherById(id);
    const payload = { teacherUid: id };
    if (data.tradeId) payload.tradeId = clean(data.tradeId);
    if (data.batchId) payload.batchId = clean(data.batchId);
    if (data.teacherId) payload.teacherId = clean(data.teacherId);
    if (data.joiningYear) payload.joiningYear = clean(data.joiningYear);
    if (data.status) payload.status = toBackendStatus(data.status);
    for (const field of ['username', 'phone', 'address', 'joiningDate', 'designation']) {
      if (data[field]) {
        payload[field] =
          field === 'username' ? clean(data[field]).toLowerCase() : clean(data[field]);
      }
    }

    const result = await callFunction('updateTeacher', payload);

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

    const assignmentWarnings = [];
    const oldTrade = current?.tradeId || '';
    const oldBatch = current?.batchId || '';
    const tradeCleared = data.tradeId !== undefined && !clean(data.tradeId);
    const batchCleared = data.batchId !== undefined && !clean(data.batchId);

    if (tradeCleared && oldTrade) {
      try {
        await callFunction('removeTeacherAssignment', { teacherUid: id, tradeId: oldTrade });
      } catch (err) {
        if (err.code !== 'not-found') assignmentWarnings.push(err.message);
      }
    } else if (payload.tradeId && payload.tradeId !== oldTrade) {
      if (oldTrade) {
        try {
          await callFunction('removeTeacherAssignment', { teacherUid: id, tradeId: oldTrade });
        } catch (err) {
          if (err.code !== 'not-found') assignmentWarnings.push(err.message);
        }
      }
      assignmentWarnings.push(...(await assignInitialScope(id, payload.tradeId, null)));
    }

    if (batchCleared && oldBatch) {
      try {
        await callFunction('removeTeacherAssignment', { teacherUid: id, batchId: oldBatch });
      } catch (err) {
        if (err.code !== 'not-found') assignmentWarnings.push(err.message);
      }
    } else if (payload.batchId && payload.batchId !== oldBatch) {
      if (oldBatch) {
        try {
          await callFunction('removeTeacherAssignment', { teacherUid: id, batchId: oldBatch });
        } catch (err) {
          if (err.code !== 'not-found') assignmentWarnings.push(err.message);
        }
      }
      assignmentWarnings.push(...(await assignInitialScope(id, null, payload.batchId)));
    }

    const fresh = await this.getTeacherById(id);

    return {
      ...(fresh || mapTeacher({ ...result, email: data.email, name: data.name })),
      notice: result.notice,
      warning,
      assignmentWarning: assignmentWarnings.join(' ')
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

  // Deactivate (soft-delete): record kept, account disabled.
  async deleteTeacher(id) {
    return callFunction('softDeleteTeacher', { teacherUid: id });
  },

  // Permanent deletion (ADMIN only, backend reference-checked): succeeds
  // only when no assignment/request records reference the teacher.
  async permanentDeleteTeacher(id, expectedLoginId) {
    return callFunction('permanentDeleteTeacher', {
      teacherUid: id,
      loginId: String(expectedLoginId || '').trim().toUpperCase(),
    });
  }
};
