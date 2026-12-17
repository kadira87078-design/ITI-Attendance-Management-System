/**
 * ITI Attendance Management System - Cloud Functions entry point (Phase 1).
 *
 * All callable functions require Firebase Authentication. Authorization is
 * enforced inside every function using trusted Firebase Auth custom claims
 * and/or Firestore user records (never frontend-supplied roles).
 *
 * Functions:
 *   healthCheck        - HTTP GET health check (no auth required)
 *   createUser         - PRINCIPAL-only account creation
 *   assignRole         - PRINCIPAL-only role changes
 *   assignTeacher      - PRINCIPAL teacher-to-class assignment
 *   processAttendance  - PRINCIPAL, TEACHER attendance submission
 *   receiveRfidEvent   - IoT RFID scan ingestion
 *   authenticateDevice - IoT device authentication
 *   validateStudentCard - RFID card-to-student validation
 *   dailyReport        - Daily attendance report
 *   monthlyReport      - Monthly attendance report
 */

import { onRequest } from "firebase-functions/v2/https";
import { adminDb } from "./utils/admin";

import { createUser } from "./auth/createUser";
import { assignRole } from "./auth/assignRole";
import { assignTeacher } from "./assignments/assignTeacher";
import { processAttendance } from "./attendance/processAttendance";
import { receiveRfidEvent } from "./iot/receiveRfidEvent";
import { authenticateDevice } from "./iot/authenticateDevice";
import { validateStudentCard } from "./iot/validateStudentCard";
import { dailyReport } from "./reports/dailyReport";
import { monthlyReport } from "./reports/monthlyReport";
import { attendancePermissionRequest } from "./attendance/attendancePermissionRequest";
import { studentAdditionRequest } from "./students/studentAdditionRequest";
import { processMachineAttendance } from "./attendance/processMachineAttendance";

/**
 * Health-check HTTP function. Verifies the backend is running and can reach
 * Firestore. Never fails hard: reports "degraded" with details instead.
 */
export const healthCheck = onRequest(async (req, res) => {
  interface HealthCheckInfo {
    service: string;
    phase: number;
    status: string;
    timestamp: string;
    functions: string[];
    checks: {
      adminSdk: string;
      firestore: string;
      firestoreError?: string;
      responseTimeMs?: number;
    };
  }

  const start = process.hrtime.bigint();
  const info: HealthCheckInfo = {
    service: "ITI Attendance Management System - Backend",
    phase: 1,
    status: "ok",
    timestamp: new Date().toISOString(),
    functions: [
      "healthCheck",
      "createUser",
      "assignRole",
      "assignTeacher",
      "processAttendance",
      "receiveRfidEvent",
      "authenticateDevice",
      "validateStudentCard",
      "dailyReport",
      "monthlyReport",
    ],
    checks: {
      adminSdk: "initialized",
      firestore: "unknown",
    },
  };

  try {
    // Lightweight connectivity probe: list a single document from any
    // collection. Failure degrades status but does not fail the request.
    await adminDb.collection("_health").limit(1).get();
    info.checks.firestore = "reachable";
  } catch (err) {
    info.status = "degraded";
    info.checks.firestore = "unreachable";
    info.checks.firestoreError = err instanceof Error ? err.message : String(err);
  }

  const end = process.hrtime.bigint();
  info.checks.responseTimeMs = Number(end - start) / 1_000_000;

  res.set("Content-Type", "application/json");
  res.status(info.status === "ok" ? 200 : 503).send(JSON.stringify(info, null, 2));
});

export { createUser };
export { resolveUsername } from "./auth/resolveUsername";
export { assignRole };
export { assignTeacher };
export { processAttendance };
export { receiveRfidEvent };
export { authenticateDevice };
export { validateStudentCard };
export { dailyReport };
export { monthlyReport };


// Phase 2 - Student Management
export { createStudent } from "./students/createStudent";
// NOTE: no bulkImportStudents module exists in this mirror (canonical
// Express backend provides it); a dangling re-export here previously broke
// `tsc`. Removed until/unless a mirror implementation is added.
export { getStudent } from "./students/getStudent";
export { listStudents } from "./students/listStudents";
export { updateStudent } from "./students/updateStudent";
export { softDeleteStudent } from "./students/softDeleteStudent";
export { permanentDeleteStudent } from "./students/permanentDeleteStudent";
export {
  assignStudentToTrade,
  unassignStudent,
  previewBulkAssignByRollRange,
  assignStudentsByRollRange,
} from "./students/assignStudentToTrade";

// Phase 2 - Teacher Management
export { createTeacher } from "./teachers/createTeacher";
export { listTeachers } from "./teachers/listTeachers";
export { updateTeacher } from "./teachers/updateTeacher";
export { softDeleteTeacher } from "./teachers/softDeleteTeacher";
export { permanentDeleteTeacher } from "./teachers/permanentDeleteTeacher";

// Phase 2 - Trade Management
export { createTrade } from "./trades/createTrade";
export { listTrades } from "./trades/listTrades";
export { updateTrade } from "./trades/updateTrade";

export { permanentDeleteTrade } from "./trades/permanentDeleteTrade";

// Phase 2 - Batch Management
export { createBatch } from "./classes/createBatch";
export { listBatches } from "./classes/listBatches";
export { updateBatch } from "./classes/updateBatch";
export { permanentDeleteBatch } from "./classes/permanentDeleteBatch";

// Holiday Requests (TEACHER/STUDENT submit; PRINCIPAL decides; ADMIN none)
export { submitHolidayRequest, listHolidayRequests, decideHolidayRequest } from "./holidays/holidayRequests";

// Phase 2 - Teacher Assignments
export { assignTeacherToBatch } from "./teacher_assignments/assignTeacherToBatch";
export { assignTeacherToTrade } from "./teacher_assignments/assignTeacherToTrade";
export { removeTeacherAssignment } from "./teacher_assignments/removeTeacherAssignment";

// Phase 2 - User Management
export { enableDisableUser } from "./users/enableDisableUser";

// Phase 2 - Machine Attendance
export { processMachineAttendance } from "./attendance/processMachineAttendance";

// Phase 2 - Attendance Permission Workflow
export { attendancePermissionRequest } from "./attendance/attendancePermissionRequest";

// Phase 2 - Student Addition Workflow
export { studentAdditionRequest } from "./students/studentAdditionRequest";
