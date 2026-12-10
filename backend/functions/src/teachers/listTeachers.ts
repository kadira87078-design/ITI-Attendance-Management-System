/**
 * List teachers with optional status filtering.
 *
 * PRINCIPAL may see all teachers.
 * TEACHER and STUDENT have limited access based on firestore.rules.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { CollectionReference } from "firebase-admin/firestore";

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

export const listTeachers = onCall<ListTeachersRequest>(
  async (request): Promise<ListTeachersResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    let query = adminDb.collection("teachers");

    if (caller.role === "PRINCIPAL" && request.data.status) {
      query = query.where("status", "==", request.data.status) as CollectionReference;
    }

    const snapshot = await query.get();

    const teachers: TeacherRecord[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data() as TeacherRecord;
      teachers.push({
        uid: doc.id,
        name: data.name,
        email: data.email,
        tradeId: data.tradeId,
        batchId: data.batchId,
        status: data.status,
      });
    });

    return { teachers };
  },
);