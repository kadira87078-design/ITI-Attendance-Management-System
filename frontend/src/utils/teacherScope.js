import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';

export const IN_QUERY_LIMIT = 10;

export const chunkIds = (items, size = IN_QUERY_LIMIT) => {
  const groups = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
};

/**
 * Teacher assignment scope from teacher_assignments (the single source of
 * truth mirrored by Firestore rules via deterministic assignment IDs).
 * Returns trade/batch IDs assigned to the teacher.
 */
export const getTeacherScopeIds = async (uid) => {
  if (!uid) return { tradeIds: [], batchIds: [] };
  const snap = await getDocs(
    query(collection(db, 'teacher_assignments'), where('teacherUid', '==', uid))
  );
  const tradeIds = new Set();
  const batchIds = new Set();
  snap.forEach((doc) => {
    const data = doc.data() || {};
    if (typeof data.tradeId === 'string' && data.tradeId.trim()) {
      tradeIds.add(data.tradeId.trim());
    }
    if (typeof data.batchId === 'string' && data.batchId.trim()) {
      batchIds.add(data.batchId.trim());
    }
  });
  return { tradeIds: [...tradeIds], batchIds: [...batchIds] };
};

export const assertValidListStatus = (status) => {
  const valid = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];
  if (status && !valid.includes(status)) {
    const err = new Error(`Invalid status. Allowed values: ${valid.join(', ')}.`);
    err.code = 'invalid-argument';
    throw err;
  }
};
