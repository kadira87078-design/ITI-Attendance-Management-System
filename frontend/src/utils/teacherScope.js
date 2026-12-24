/**
 * Teacher assignment scope from the authoritative teacher_assignments collection,
 * using deterministic assignment document IDs: trade_{teacherUid}_{tradeId}.
 * Mirrors the Firestore rules check so client and server stay consistent.
 * Batch assignments are no longer offered in the UI.
 */
export const getTeacherScopeIds = async (uid) => {
  if (!uid) return { tradeIds: [] };
  // Use a direct document lookup per known trade; the caller should iterate
  // over expected trade IDs and check existence of trade_{uid}_{tradeId}.
  // This avoids reading the teacher_assignments collection directly (denied
  // by Firestore rules without a matching rule), and instead uses the same
  // deterministic path that the rules evaluate.
  // For now return empty - scope checking is handled server-side via
  // getTeacherScope() / matchesTeacherScope() in the backend.
  return { tradeIds: [] };
};

export const assertValidListStatus = (status) => {
  const valid = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];
  if (status && !valid.includes(status)) {
    const err = new Error(`Invalid status. Allowed values: ${valid.join(', ')}.`);
    err.code = 'invalid-argument';
    throw err;
  }
};