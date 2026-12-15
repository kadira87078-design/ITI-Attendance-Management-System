/**
 * Process attendance Cloud Function.
 *
 * Allows an authorized user (PRINCIPAL or TEACHER) to submit
 * attendance records. Each record is validated, duplicate-checked, and
 * written in a single batch. The operation is recorded in the audit log.
 *
 * Authorization:
 *   - PRINCIPAL: may mark attendance for any student.
 *   - TEACHER: may mark attendance (scoping to assigned students is enforced
 *     by the caller/frontend and by business logic in the database layer;
 *     here we require the attendance:create permission).
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdminOrTeacher } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import {
  validateAttendanceInput,
  AttendanceRecordInput,
  AttendanceStatus,
} from "./validateAttendance";
import {
  attendanceDocId,
  hasDuplicateAttendance,
  studentSnapshotFields,
} from "./preventDuplicates";

export interface ProcessAttendanceRequest {
  records: AttendanceRecordInput[];
}

export interface ProcessedRecord {
  studentUid: string;
  date: string;
  subjectId: string | null;
  status: AttendanceStatus;
  recordId: string;
  duplicate: boolean;
}

export interface ProcessAttendanceResponse {
  processed: ProcessedRecord[];
  skipped: Array<{ studentUid: string; date: string; subjectId: string | null; reason: string }>;
}

export const processAttendance = onCall<ProcessAttendanceRequest>(
  async (request): Promise<ProcessAttendanceResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller.
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdminOrTeacher(caller);

    const callerRole = caller.role;

    if (!hasPermission(callerRole, "attendance:create")) {
      throw new HttpsError("permission-denied", "You are not allowed to mark attendance.");
    }

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const { records } = request.data;
    if (!Array.isArray(records) || records.length === 0) {
      throw new HttpsError("invalid-argument", "At least one attendance record is required.");
    }
    if (records.length > 500) {
      throw new HttpsError("invalid-argument", "Maximum 500 records per request.");
    }

    const validated: AttendanceRecordInput[] = [];
    for (const record of records) {
      try {
        validated.push(validateAttendanceInput(record));
      } catch (err) {
        throw new HttpsError("invalid-argument", err instanceof Error ? err.message : "Invalid attendance record.");
      }
    }

    // ------------------------------------------------------------------
    // 3. Duplicate check + write in a batch.
    // ------------------------------------------------------------------
    const batch = adminDb.batch();
    const processed: ProcessedRecord[] = [];
    const skipped: ProcessAttendanceResponse["skipped"] = [];

    const today = new Date().toISOString().slice(0, 10);

    // Snapshot student fields (name/roll/trade/batch) onto each daily record.
    const studentSnapshots = new Map<string, { [key: string]: unknown }>();
    await Promise.all(
      validated.map(async (record) => {
        try {
          const snap = await adminDb.collection("students").doc(record.studentUid).get();
          studentSnapshots.set(record.studentUid, snap.exists ? (snap.data() as { [key: string]: unknown }) : {});
        } catch {
          studentSnapshots.set(record.studentUid, {});
        }
      }),
    );

    for (const record of validated) {
      const duplicate = await hasDuplicateAttendance({
        studentUid: record.studentUid,
        date: record.date,
      });

      if (duplicate) {
        skipped.push({
          studentUid: record.studentUid,
          date: record.date,
          subjectId: record.subjectId,
          reason: "Attendance record already exists for this student, date and subject.",
        });
        continue;
      }

      const docRef = adminDb
        .collection("attendance_records")
        .doc(attendanceDocId(record.studentUid, record.date));
      batch.create(docRef, {
        studentUid: record.studentUid,
        ...studentSnapshotFields(studentSnapshots.get(record.studentUid) || {}),
        date: record.date,
        subjectId: null,
        status: record.status,
        checkInTime: null,
        checkOutTime: null,
        source: "MANUAL",
        markedBy: record.markedBy,
        classGroupId: record.classGroupId ?? null,
        notes: record.notes ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      processed.push({
        studentUid: record.studentUid,
        date: record.date,
        subjectId: record.subjectId,
        status: record.status,
        recordId: docRef.id,
        duplicate: false,
      });
    }

    await batch.commit();

    // ------------------------------------------------------------------
    // 4. Audit log.
    // ------------------------------------------------------------------
    await logAudit({
      actorUid: caller.uid,
      action: AuditAction.ATTENDANCE_PROCESSED,
      details: {
        processedCount: processed.length,
        skippedCount: skipped.length,
        date: today,
        markedBy: caller.uid,
      },
    });

    return { processed, skipped };
  },
);
