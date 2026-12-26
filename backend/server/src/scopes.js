"use strict";

// Teacher assignment scope helpers ported from
// backend/functions/src/utils/scopes.ts. `teacher_assignments` is the single
// source of truth for what a teacher may access. Deterministic assignment
// document IDs: trade_{teacherUid}_{tradeId}.

const { adminDb } = require("./admin");

const FIRESTORE_IN_LIMIT = 10;

function chunk(values, size = FIRESTORE_IN_LIMIT) {
  if (size <= 0) {
    throw new Error("Chunk size must be positive.");
  }
  const groups = [];
  for (let index = 0; index < values.length; index += size) {
    groups.push(values.slice(index, index + size));
  }
  return groups;
}

// Resolves a teacher's assigned trades from Firestore.
async function getTeacherScope(teacherUid) {
  const snapshot = await adminDb
    .collection("teacher_assignments")
    .where("teacherUid", "==", teacherUid)
    .get();

  const tradeIds = new Set();

  (snapshot.docs || []).forEach((doc) => {
    const data = doc.data() || {};
    if (typeof data.tradeId === "string" && data.tradeId.trim().length > 0) {
      tradeIds.add(data.tradeId.trim());
    }
  });

  return { tradeIds: Array.from(tradeIds) };
}

function hasTeacherScope(scope) {
  return scope.tradeIds.length > 0;
}

// True when a student record falls inside the teacher's assignment scope.
function matchesTeacherScope(data, scope) {
  if (!data) {
    return false;
  }
  const tradeId = typeof data.tradeId === "string" ? data.tradeId : "";
  return tradeId.length > 0 && scope.tradeIds.includes(tradeId);
}

// Every student inside the teacher's scope.
async function listStudentsInScope(scope) {
  const students = new Map();

  for (const group of chunk(scope.tradeIds)) {
    const snapshot = await adminDb
      .collection("Students")
      .where("tradeId", "in", group)
      .get();
    snapshot.forEach((doc) => {
      students.set(doc.id, { id: doc.id, data: doc.data() });
    });
  }

  return Array.from(students.values());
}

// Deterministic assignment IDs used by Firestore Security Rules.
function tradeAssignmentId(teacherUid, tradeId) {
  return `trade_${teacherUid}_${tradeId}`;
}

module.exports = {
  FIRESTORE_IN_LIMIT,
  chunk,
  getTeacherScope,
  hasTeacherScope,
  matchesTeacherScope,
  listStudentsInScope,
  tradeAssignmentId,
};
