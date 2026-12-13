import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid } from '../firebase/session';
import { assertValidListStatus, chunkIds, getTeacherScopeIds } from '../utils/teacherScope';
import { callFunction, fromBackendStatus, normalizeError, toBackendStatus } from './api';

export const mapSubject = (subject) => ({
  id: subject.id,
  code: subject.code || subject.id,
  name: subject.name || '',
  tradeId: subject.tradeId || '',
  classBatchId: subject.classBatchId || '',
  level: subject.level || '',
  status: fromBackendStatus(subject.status),
  backendStatus: subject.status
});

export const subjectService = {
  // Hybrid migration: listing is a pure read (no audit side-effects), so it
  // uses the Client SDK directly with the same scoping as the former
  // listSubjects callable: PRINCIPAL all (trade/status filters in query),
  // TEACHER only subjects in assigned trades, STUDENT denied. Status is
  // post-filtered for teachers, as before.
  // createSubject/updateSubject/deactivateSubject remain on the trusted
  // backend (audit logging).
  async getSubjects(filters = {}) {
    try {
      const status = filters.status || '';
      assertValidListStatus(status);
      const tradeId =
        typeof filters.tradeId === 'string' && filters.tradeId.trim()
          ? filters.tradeId.trim()
          : undefined;

      const role = await getSessionRole();
      if (!role) {
        const err = new Error('Authentication required.');
        err.code = 'unauthenticated';
        throw err;
      }
      if (role === 'student') {
        const err = new Error('Students cannot list subjects.');
        err.code = 'permission-denied';
        throw err;
      }

      const byId = new Map();
      const addDocs = (snap) =>
        snap.forEach((doc) => byId.set(doc.id, { id: doc.id, ...doc.data() }));

      if (role === 'principal') {
        let subjectsQuery = collection(db, 'subjects');
        if (tradeId) subjectsQuery = query(subjectsQuery, where('tradeId', '==', tradeId));
        if (status) subjectsQuery = query(subjectsQuery, where('status', '==', status));
        addDocs(await getDocs(subjectsQuery));
      } else {
        const scope = await getTeacherScopeIds(getSessionUid());
        const allowedTradeIds = tradeId
          ? scope.tradeIds.filter((id) => id === tradeId)
          : scope.tradeIds;
        if (!allowedTradeIds.length) return [];

        for (const group of chunkIds(allowedTradeIds)) {
          addDocs(
            await getDocs(query(collection(db, 'subjects'), where('tradeId', 'in', group)))
          );
        }
      }

      let records = [...byId.values()];
      if (status) records = records.filter((subject) => subject.status === status);
      return records.map(mapSubject);
    } catch (err) {
      throw normalizeError(err);
    }
  },

  async createSubject(data) {
    return callFunction('createSubject', {
      code: String(data.code || '').trim().toUpperCase(),
      name: String(data.name || '').trim(),
      tradeId: String(data.tradeId || '').trim(),
      classBatchId: data.classBatchId ? String(data.classBatchId).trim() : '',
      level: data.level ? String(data.level).trim() : 'General',
      status: toBackendStatus(data.status || 'Active')
    });
  },

  async updateSubject(subjectId, data) {
    const payload = { subjectId };
    if (data.name) payload.name = String(data.name).trim();
    if (data.classBatchId) payload.classBatchId = String(data.classBatchId).trim();
    if (data.level) payload.level = String(data.level).trim();
    if (data.status) payload.status = toBackendStatus(data.status);
    return callFunction('updateSubject', payload);
  },

  async deactivateSubject(subjectId) {
    return callFunction('deactivateSubject', { subjectId });
  }
};
