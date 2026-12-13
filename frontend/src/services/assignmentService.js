import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase/client';
import { callFunction, normalizeError } from './api';

export const assignmentService = {
  /**
   * PRINCIPAL-only read of teacher_assignments, allowed by firestore.rules.
   * There is no listTeacherAssignments callable in the backend.
   */
  async listAssignments() {
    try {
      const snapshot = await getDocs(collection(db, 'teacher_assignments'));
      return snapshot.docs.map((docSnap) => {
        const data = docSnap.data() || {};
        return {
          id: docSnap.id,
          teacherUid: data.teacherUid || '',
          tradeId: data.tradeId || '',
          batchId: data.batchId || '',
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null
        };
      });
    } catch (err) {
      throw normalizeError(err, 'Could not load teacher assignments.');
    }
  },

  async assignToTrade(teacherUid, tradeId) {
    return callFunction('assignTeacherToTrade', { teacherUid, tradeId });
  },

  async assignToBatch(teacherUid, batchId) {
    return callFunction('assignTeacherToBatch', { teacherUid, batchId });
  },

  async remove(teacherUid, { tradeId, batchId }) {
    const payload = { teacherUid };
    if (tradeId) payload.tradeId = tradeId;
    if (batchId) payload.batchId = batchId;
    return callFunction('removeTeacherAssignment', payload);
  }
};
