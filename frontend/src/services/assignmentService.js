import { callFunction, normalizeError } from './api';

export const assignmentService = {
  /**
   * ADMIN/PRINCIPAL-only read via the trusted backend `listTeacherAssignments`
   * callable (Phase 12B Task 6). The former direct Client-SDK read of the
   * excluded legacy `teacher_assignments` collection is denied by the
   * current deny-by-default rules ("No matching allow statements").
   */
  async listAssignments() {
    try {
      const data = await callFunction('listTeacherAssignments', {});
      const assignments = Array.isArray(data?.assignments) ? data.assignments : [];
      return assignments.map((assignment) => ({
        id: assignment.id || '',
        teacherUid: assignment.teacherUid || '',
        tradeId: assignment.tradeId || '',
        batchId: assignment.batchId || '',
        createdAt:
          typeof assignment.createdAt === 'string'
            ? assignment.createdAt
            : assignment.createdAt?.toDate?.()?.toISOString?.() || null
      }));
    } catch (err) {
      throw normalizeError(err, 'Could not load teacher assignments.');
    }
  },

  async assignToTrade(teacherUid, tradeId) {
    return callFunction('assignTeacherToTrade', { teacherUid, tradeId });
  },

  async remove(teacherUid, { tradeId }) {
    const payload = { teacherUid };
    if (tradeId) payload.tradeId = tradeId;
    return callFunction('removeTeacherAssignment', payload);
  }
};
