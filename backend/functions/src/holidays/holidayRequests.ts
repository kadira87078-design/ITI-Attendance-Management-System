/**
 * Holiday request Cloud Functions (mirror of the server backend handlers
 * submitHolidayRequest / listHolidayRequests / decideHolidayRequest —
 * behaviour must stay consistent).
 *
 * TEACHER and STUDENT submit and view only their own requests. Only a
 * PRINCIPAL approves/rejects. ADMIN is denied submission, listing, and
 * decisions (explicit role guards — never permission wildcards).
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import {
  getCallerUser,
  requireAnyAuthenticated,
  requirePrincipal,
  requireTeacherOrStudent,
} from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface SubmitHolidayRequestRequest {
  fromDate: string;
  toDate: string;
  reason: string;
  tradeId?: string;
}

export interface HolidayRequestRecord {
  requestId: string;
  requesterUid: string;
  requesterRole: string;
  requesterName: string;
  fromDate: string;
  toDate: string;
  reason: string;
  tradeId: string;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionRemark: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export const HOLIDAY_REQUEST_MAX_DAYS = 31;
const HOLIDAY_REQUEST_STATUSES = ["PENDING", "APPROVED", "REJECTED"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Pure input validation/normalisation (exported for tests). */
export function validateHolidayRequestInput(data: Partial<SubmitHolidayRequestRequest>): {
  fromDate: string;
  toDate: string;
  reason: string;
  tradeId: string;
} {
  const fromDate = String(data?.fromDate || "").trim();
  const toDate = String(data?.toDate || "").trim();
  const reason = String(data?.reason || "").trim().slice(0, 500);
  if (!isValidDateString(fromDate) || !isValidDateString(toDate)) {
    throw new HttpsError("invalid-argument", "Valid from and to dates (YYYY-MM-DD) are required.");
  }
  if (toDate < fromDate) {
    throw new HttpsError("invalid-argument", "To date cannot be before From date.");
  }
  const today = new Date().toISOString().slice(0, 10);
  if (fromDate < today) {
    throw new HttpsError("invalid-argument", "Holiday requests must be for today or a future date.");
  }
  const spanDays = Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86400000) + 1;
  if (spanDays > HOLIDAY_REQUEST_MAX_DAYS) {
    throw new HttpsError("invalid-argument", `Holiday request range cannot exceed ${HOLIDAY_REQUEST_MAX_DAYS} days.`);
  }
  if (!reason) {
    throw new HttpsError("invalid-argument", "Reason is required.");
  }
  const tradeId = String(data?.tradeId || "").trim().toUpperCase();
  return { fromDate, toDate, reason, tradeId };
}

export const submitHolidayRequest = onCall<SubmitHolidayRequestRequest>(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Authentication required.");
  }
  const caller = await getCallerUser(request.auth.uid);
  requireTeacherOrStudent(caller);

  const { fromDate, toDate, reason, tradeId } = validateHolidayRequestInput(request.data || ({} as SubmitHolidayRequestRequest));
  if (tradeId) {
    const tradeDoc = await adminDb.collection("trades").doc(tradeId).get();
    if (!tradeDoc.exists) {
      throw new HttpsError("not-found", "Specified trade does not exist.");
    }
  }
  const callerDoc = await adminDb
    .collection(caller.role.toLowerCase() + "s")
    .doc(caller.uid)
    .get();
  const requesterName =
    (callerDoc.exists && ((callerDoc.data() || {}).name as string)) || caller.email || "";
  const now = new Date();
  const ref = await adminDb.collection("holiday_requests").add({
    requesterUid: caller.uid,
    requesterRole: caller.role,
    requesterName,
    fromDate,
    toDate,
    reason,
    tradeId,
    status: "PENDING",
    decidedBy: null,
    decidedAt: null,
    decisionRemark: null,
    createdAt: now,
    updatedAt: now,
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: ref.id,
    action: AuditAction.REQUEST_SUBMITTED,
    details: { requestId: ref.id, requesterRole: caller.role, fromDate, toDate, tradeId },
  });
  return { requestId: ref.id, status: "PENDING", fromDate, toDate, tradeId: tradeId || null };
});

export const listHolidayRequests = onCall<{ status?: string }>(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Authentication required.");
  }
  const caller = await getCallerUser(request.auth.uid);
  requireAnyAuthenticated(caller);
  if (caller.role === "ADMIN") {
    throw new HttpsError("permission-denied", "Administrators cannot view holiday requests.");
  }
  const statusFilter = String(request.data?.status || "").trim().toUpperCase();
  if (statusFilter && !HOLIDAY_REQUEST_STATUSES.includes(statusFilter)) {
    throw new HttpsError("invalid-argument", "Invalid status. Allowed values: PENDING, APPROVED, REJECTED.");
  }
  const base = adminDb.collection("holiday_requests");
  const scoped: FirebaseFirestore.Query =
    caller.role === "TEACHER" || caller.role === "STUDENT"
      ? base.where("requesterUid", "==", caller.uid)
      : base;
  const filtered = statusFilter ? scoped.where("status", "==", statusFilter) : scoped;
  const snap = await filtered.limit(200).get();
  const toIso = (v: unknown): string | null =>
    v && typeof (v as { toDate?: unknown }).toDate === "function"
      ? ((v as { toDate: () => Date }).toDate()).toISOString()
      : null;
  const requests: HolidayRequestRecord[] = snap.docs.map((docSnap) => {
    const x = docSnap.data() || {};
    return {
      requestId: docSnap.id,
      requesterUid: x.requesterUid || "",
      requesterRole: x.requesterRole || "",
      requesterName: x.requesterName || "",
      fromDate: x.fromDate || "",
      toDate: x.toDate || "",
      reason: x.reason || "",
      tradeId: x.tradeId || "",
      status: x.status || "PENDING",
      decidedBy: x.decidedBy || null,
      decidedAt: toIso(x.decidedAt),
      decisionRemark: x.decisionRemark || null,
      createdAt: toIso(x.createdAt),
      updatedAt: toIso(x.updatedAt),
    };
  });
  requests.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { requests };
});

export const decideHolidayRequest = onCall<{ requestId: string; decision: string; remark?: string }>(
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }
    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const requestId = String(request.data?.requestId || "").trim();
    if (!requestId) {
      throw new HttpsError("invalid-argument", "Request ID is required.");
    }
    const decision = String(request.data?.decision || "").trim().toUpperCase();
    if (decision !== "APPROVED" && decision !== "REJECTED") {
      throw new HttpsError("invalid-argument", "Decision must be APPROVED or REJECTED.");
    }
    const ref = adminDb.collection("holiday_requests").doc(requestId);
    const remark = String(request.data?.remark || "").trim().slice(0, 500);
    // Transactional decision (mirror of the Express backend): PENDING
    // check + write are atomic, so simultaneous conflicting decisions
    // cannot both succeed. Audit is written only after commit.
    let req: Record<string, unknown> = {};
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new HttpsError("not-found", "Holiday request not found.");
      }
      req = snap.data() || {};
      if (req.status !== "PENDING") {
        throw new HttpsError("failed-precondition", "Holiday request is not pending.");
      }
      tx.update(ref, {
        status: decision,
        decidedBy: caller.uid,
        decidedAt: new Date(),
        decisionRemark: remark || null,
        updatedAt: new Date(),
      });
    });
    await logAudit({
      actorUid: caller.uid,
      targetUid: ref.id,
      action: decision === "APPROVED" ? AuditAction.REQUEST_APPROVED : AuditAction.REQUEST_REJECTED,
      details: {
        requestId: ref.id,
        requesterUid: req.requesterUid || "",
        decision,
        fromDate: req.fromDate || "",
        toDate: req.toDate || "",
      },
    });
    return { requestId: ref.id, status: decision };
  },
);
