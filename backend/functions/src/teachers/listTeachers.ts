/**
 * List teachers.
 *
 * PRINCIPAL may see all teachers and filter by status.
 * TEACHER may see only their own teacher record; this prevents one teacher
 * from enumerating colleagues. STUDENT is denied.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface TeacherRecord {
  uid: string;
  name: string;
  email: string;
  tradeId: string;
  batchId: string;
  status: string;
  createdAt?: any;
}

export interface ListTeachersRequest {
  status?: string;
}

export interface ListTeachersResponse {
  teachers: TeacherRecord[];
}

function toRecord(id: string, data: FirebaseFirestore.DocumentData): TeacherRecord {
  return {
    uid: id,
    name: data.name ?? "",
    email: data.email ?? "",
    tradeId: data.tradeId ?? "",
    batchId: data.batchId ?? "",
    status: data.status ?? "",
  };
}

export const listTeachers = onCall<ListTeachersRequest>(
  async (request): Promise<ListTeachersResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAnyAuthenticated(caller);

    const status = request.data?.status;
    if (status !== undefined && status !== null && status !== "" && !isValidStatus(status)) {
      throw new HttpsError(
        "invalid-argument",
        `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
      );
    }

    let teachers: TeacherRecord[];

    if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
      let query: FirebaseFirestore.Query = adminDb.collection("teachers");
      if (status) {
        query = query.where("status", "==", status);
      }
      const snapshot = await query.get();
      teachers = snapshot.docs.map((doc) => toRecord(doc.id, doc.data()));
    } else if (caller.role === "TEACHER") {
      const doc = await adminDb.collection("teachers").doc(caller.uid).get();
      teachers = doc.exists ? [toRecord(doc.id, doc.data() ?? {})] : [];
    } else {
      throw new HttpsError("permission-denied", "Students cannot list teachers.");
    }

    if (status) {
      teachers = teachers.filter((teacher) => teacher.status === status);
    }

    return { teachers };
  },
);
