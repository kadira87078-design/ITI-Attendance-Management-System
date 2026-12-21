import { callFunction, fromBackendStatus, toBackendStatus } from './api';
import { authService } from '../features/auth/services/authService';
import { joiningYearOf } from '../utils/dateUtils';

export const mapTeacher = (teacher) => ({
  id: teacher.uid,
  uid: teacher.uid,
  teacherId: teacher.teacherId || '',
  joiningYear: joiningYearOf(teacher),
  loginId:
    teacher.loginId ||
    (teacher.tradeId && joiningYearOf(teacher) ? `${teacher.tradeId}@${joiningYearOf(teacher)}` : ''),
  name: teacher.name || '',
  email: teacher.email || '',
  username: teacher.username || teacher.email || '',
  phone: teacher.phone || '',
  address: teacher.address || '',
  joiningDate: teacher.joiningDate || '',
  designation: teacher.designation || '',
  tradeId: teacher.tradeId || '',
  trades: teacher.tradeId ? [teacher.tradeId] : [],
  status: fromBackendStatus(teacher.status),
  backendStatus: teacher.status
});

const clean = (value) => String(value || '').trim();

const assignInitialScope = async (uid, tradeId) => {
  const warnings = [];
  if (tradeId) {
    try {
      await callFunction('assignTeacherToTrade', { teacherUid: uid, tradeId });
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
    // Required for new registrations (server enforces validity/uniqueness).
    if (clean(data.phone)) payload.phone = clean(data.phone);
    // Joining date is stored canonically (YYYY-MM-DD); the backend derives
    // the joining year for the Login ID from it. Legacy callers may still
    // supply joiningYear alone.
    const joiningDate = clean(data.joiningDate);
    const derivedYear = joiningDate ? String(joiningDate).slice(0, 4) : '';
    const joiningYear = derivedYear || clean(data.joiningYear);
    if (joiningDate) payload.joiningDate = joiningDate;
    if (joiningYear) payload.joiningYear = joiningYear;
    // Phase 7 Correction: email is entered manually by ADMIN and is NEVER
    // generated (Login ID TRADE@JOINING_YEAR is a separate identifier).
    // The backend also enforces a valid, unique manual email.
    if (!clean(data.email)) {
      throw new Error('Email is required. Enter the teacher\u2019s email address.');
    }
    payload.email = clean(data.email);
    payload.password = clean(data.password) || 'teacher';
    payload.confirmPassword = clean(data.confirmPassword) || payload.password;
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
      payload.tradeId
    );

    return {
      ...mapTeacher({ ...result, tradeId: payload.tradeId }),
      notice: result.notice,
      profileWarning,
      assignmentWarning: assignmentWarnings.join(' ')
    };
  },

  async updateTeacher(id, data) {
    const current = await this.getTeacherById(id);
    const payload = { teacherUid: id };
    if (data.tradeId) payload.tradeId = clean(data.tradeId);
    if (data.teacherId) payload.teacherId = clean(data.teacherId);
    if (data.joiningDate !== undefined) payload.joiningDate = clean(data.joiningDate);
    if (data.joiningYear) payload.joiningYear = clean(data.joiningYear);
    if (data.phone !== undefined) payload.phone = clean(data.phone);
    if (data.email !== undefined) payload.email = clean(data.email);
    if (data.status) payload.status = toBackendStatus(data.status);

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

    if (payload.tradeId && payload.tradeId !== oldTrade) {
      if (oldTrade) {
        try {
          await callFunction('removeTeacherAssignment', { teacherUid: id, tradeId: oldTrade });
        } catch (err) {
          if (err.code !== 'not-found') assignmentWarnings.push(err.message);
        }
      }
      assignmentWarnings.push(...(await assignInitialScope(id, payload.tradeId)));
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
