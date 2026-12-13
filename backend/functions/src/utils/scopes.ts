/**
 * Teacher assignment scope helpers.
 *
 * `teacher_assignments` is the single source of truth for what a teacher may
 * access. Each assignment document links one teacher to either a trade or a
 * batch. All read scoping (Cloud Functions and Firestore rules) must use the
 * same deterministic assignment document IDs:
 *
 *   trade_{teacherUid}_{tradeId}
 *   batch_{teacherUid}_{batchId}
 */

import { adminDb } from "./admin";

/** Firestore allows at most 10 values in a `where(..., "in", ...)` clause. */
export const FIRESTORE_IN_LIMIT = 10;

export interface TeacherScope {
  tradeIds: string[];
  batchIds: string[];
}

export interface ScopedStudent {
  id: string;
  data: FirebaseFirestore.DocumentData;
}

export function chunk<T>(values: T[], size: number = FIRESTORE_IN_LIMIT): T[][] {
  if (size <= 0) {
    throw new Error("Chunk size must be positive.");
  }
  const groups: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    groups.push(values.slice(index, index + size));
  }
  return groups;
}

/** Resolves a teacher's assigned trades and batches from Firestore. */
export async function getTeacherScope(teacherUid: string): Promise<TeacherScope> {
  const snapshot = await adminDb
    .collection("teacher_assignments")
    .where("teacherUid", "==", teacherUid)
    .get();

  const tradeIds = new Set<string>();
  const batchIds = new Set<string>();

  snapshot.forEach((doc) => {
    const data = doc.data() ?? {};
    if (typeof data.tradeId === "string" && data.tradeId.trim().length > 0) {
      tradeIds.add(data.tradeId.trim());
    }
    if (typeof data.batchId === "string" && data.batchId.trim().length > 0) {
      batchIds.add(data.batchId.trim());
    }
  });

  return { tradeIds: Array.from(tradeIds), batchIds: Array.from(batchIds) };
}

export function hasTeacherScope(scope: TeacherScope): boolean {
  return scope.tradeIds.length > 0 || scope.batchIds.length > 0;
}

/** True when a student record falls inside the teacher's assignment scope. */
export function matchesTeacherScope(
  data: FirebaseFirestore.DocumentData | undefined,
  scope: TeacherScope,
): boolean {
  if (!data) {
    return false;
  }
  const tradeId = typeof data.tradeId === "string" ? data.tradeId : "";
  const batchId = typeof data.batchId === "string" ? data.batchId : "";
  return (
    (tradeId.length > 0 && scope.tradeIds.includes(tradeId)) ||
    (batchId.length > 0 && scope.batchIds.includes(batchId))
  );
}

/**
 * Returns every student that is inside a teacher's scope.
 *
 * The union of trade-scoped and batch-scoped queries is intentional: a teacher
 * assigned to a batch must see that batch even when they are not assigned to
 * the batch's trade, and vice versa.
 */
export async function listStudentsInScope(scope: TeacherScope): Promise<ScopedStudent[]> {
  const students = new Map<string, ScopedStudent>();

  for (const group of chunk(scope.tradeIds)) {
    const snapshot = await adminDb
      .collection("students")
      .where("tradeId", "in", group)
      .get();
    snapshot.forEach((doc) => {
      students.set(doc.id, { id: doc.id, data: doc.data() });
    });
  }

  for (const group of chunk(scope.batchIds)) {
    const snapshot = await adminDb
      .collection("students")
      .where("batchId", "in", group)
      .get();
    snapshot.forEach((doc) => {
      students.set(doc.id, { id: doc.id, data: doc.data() });
    });
  }

  return Array.from(students.values());
}

/** Deterministic assignment IDs used by Firestore Security Rules. */
export function tradeAssignmentId(teacherUid: string, tradeId: string): string {
  return `trade_${teacherUid}_${tradeId}`;
}

export function batchAssignmentId(teacherUid: string, batchId: string): string {
  return `batch_${teacherUid}_${batchId}`;
}
