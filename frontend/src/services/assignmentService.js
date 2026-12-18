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

  async remove(teacherUid, { tradeId }) {
    const payload = { teacherUid };
    if (tradeId) payload.tradeId = tradeId;
    return callFunction('removeTeacherAssignment', payload);
  }
};
