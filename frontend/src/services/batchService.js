import {
  collection,
  documentId,
  getDocs,
  query,
  where
} from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid } from '../firebase/session';
import { assertValidListStatus, chunkIds, getTeacherScopeIds } from '../utils/teacherScope';
import { callFunction, fromBackendStatus, normalizeError, toBackendStatus } from './api';

export const mapBatch = (batch) => ({
  id: batch.id,
  name: batch.name || '',
  tradeId: batch.tradeId || '',
  academicYear: batch.academicYear || '',
  status: fromBackendStatus(batch.status),
  backendStatus: batch.status
});

export const batchService = {
  // Hybrid migration: listing is a pure read (no audit side-effects), so it
  // uses the Client SDK directly with the same scoping as the former
  // listBatches callable: PRINCIPAL all (trade/status filters in query),
  // TEACHER only assigned-trade batches plus explicitly assigned batches,
  // STUDENT denied. Status is post-filtered for teachers, as before.
  // createBatch/updateBatch remain on the trusted backend (audit logging).
  async getBatches(filters = {}) {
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
        const err = new Error('Students cannot list batches.');
        err.code = 'permission-denied';
        throw err;
      }

      const byId = new Map();
      const addDocs = (snap) =>
        snap.forEach((doc) => byId.set(doc.id, { id: doc.id, ...doc.data() }));

      if (role === 'principal' || role === 'admin') {
        let batchesQuery = collection(db, 'batches');
        if (tradeId) batchesQuery = query(batchesQuery, where('tradeId', '==', tradeId));
        if (status) batchesQuery = query(batchesQuery, where('status', '==', status));
        addDocs(await getDocs(batchesQuery));
      } else {
        const scope = await getTeacherScopeIds(getSessionUid());
        if (!scope.tradeIds.length && !scope.batchIds.length) return [];

        const tradeIds = tradeId
          ? scope.tradeIds.filter((id) => id === tradeId)
          : scope.tradeIds;
        for (const group of chunkIds(tradeIds)) {
          addDocs(
            await getDocs(query(collection(db, 'batches'), where('tradeId', 'in', group)))
          );
        }

        const batchIds = tradeId ? [] : scope.batchIds;
        for (const group of chunkIds(batchIds)) {
          addDocs(
            await getDocs(
              query(collection(db, 'batches'), where(documentId(), 'in', group))
            )
          );
        }
      }

      let records = [...byId.values()];
      if (status) records = records.filter((batch) => batch.status === status);
      return records.map(mapBatch);
    } catch (err) {
      throw normalizeError(err);
    }
  },

  async createBatch(data) {
    return callFunction('createBatch', {
      name: String(data.name || '').trim(),
      tradeId: data.tradeId ? String(data.tradeId).trim() : '',
      academicYear: data.academicYear ? String(data.academicYear).trim() : '',
      status: toBackendStatus(data.status || 'Active')
    });
  },

  async updateBatch(batchId, data) {
    const payload = { batchId };
    if (data.name) payload.name = String(data.name).trim();
    if (data.tradeId) payload.tradeId = String(data.tradeId).trim();
    if (data.academicYear) payload.academicYear = String(data.academicYear).trim();
    if (data.status) payload.status = toBackendStatus(data.status);
    return callFunction('updateBatch', payload);
  },

  async deactivateBatch(batchId) {
    return callFunction('updateBatch', {
      batchId,
      status: 'INACTIVE'
    });
  },

  // Permanent deletion (ADMIN only, backend reference-checked): succeeds
  // only when nothing references the batch; historical attendance blocks it.
  async permanentDeleteBatch(batchId, expectedBatchId) {
    return callFunction('permanentDeleteBatch', {
      batchId,
      expectedBatchId,
    });
  }
};
