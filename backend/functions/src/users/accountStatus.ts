/**
 * Account status synchronization.
 *
 * A user's sign-in ability and every profile document must agree. Disabling or
 * suspending an account:
 *   1. disables the Firebase Authentication user,
 *   2. revokes refresh tokens so a stolen session cannot mint new ID tokens,
 *   3. updates the role-specific profile status (the authoritative status read by
 *      `getCallerUser` on every callable), and
 *   4. mirrors the status onto the matching `students/{uid}` / `teachers/{uid}`
 *      document when it exists.
 *
 * Cloud Functions already verify the profile status on every call, so a suspended
 * user is blocked immediately even while an old ID token has not yet expired.
 */

import * as admin from "firebase-admin";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { resolveStudentRef } from "../utils/students";
import { UserStatus } from "../utils/permissions";

export interface AccountStatusResult {
  uid: string;
  status: UserStatus;
  role: string | null;
}

export async function applyAccountStatus(
  targetUid: string,
  status: UserStatus,
  options: { requireProfile?: boolean } = {},
): Promise<AccountStatusResult> {
  // Check all role-specific collections for the user profile.
  let userDoc: admin.firestore.DocumentSnapshot | null = null;
  let userCollection: string | null = null;
  for (const coll of ["admins", "principals", "teachers", "students"]) {
    const doc = await adminDb.collection(coll).doc(targetUid).get();
    if (doc.exists) {
      userDoc = doc;
      userCollection = coll;
      break;
    }
  }

  const studentRef = adminDb.collection("students").doc(targetUid);
  const teacherRef = adminDb.collection("teachers").doc(targetUid);

  const [studentDoc, teacherDoc] = await Promise.all([
    studentRef.get(),
    teacherRef.get(),
  ]);

  if (!userDoc && !studentDoc.exists && !teacherDoc.exists) {
    throw new HttpsError("not-found", "User profile not found.");
  }

  const disabled = status !== "ACTIVE";

  // Update Auth first. If this fails we must not leave the profiles claiming a
  // status that the sign-in account does not enforce.
  await adminAuth.updateUser(targetUid, { disabled });
  if (disabled) {
    try {
      await adminAuth.revokeRefreshTokens(targetUid);
    } catch (err) {
      console.error("Failed to revoke refresh tokens.", err);
    }
  }

  const now = new Date();
  const batch = adminDb.batch();

  if (userDoc && userCollection) {
    batch.update(adminDb.collection(userCollection).doc(targetUid), { status, updatedAt: now });
  }
  if (studentDoc.exists) {
    batch.update(adminDb.collection("students").doc(targetUid), { status, updatedAt: now });
  }
  if (teacherDoc.exists) {
    batch.update(teacherRef, { status, updatedAt: now });
  }

  // A batch with no writes is harmless but pointless.
  if (userDoc || studentDoc.exists || teacherDoc.exists) {
    await batch.commit();
  }

  const role = userDoc ? ((userDoc.data()?.role as string | undefined) ?? null) : null;

  return { uid: targetUid, status, role };
}
