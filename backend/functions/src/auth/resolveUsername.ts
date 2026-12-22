/**
 * Resolve a login username to its registered email address.
 *
 * Public on purpose (the caller is not authenticated yet — that is the
 * point of the lookup), but anti-enumeration by design: unknown users,
 * malformed input, and missing emails all fail with the SAME generic
 * "Invalid username or password." unauthenticated error, indistinguishable
 * from a wrong-password failure on the client. Usernames are normalized
 * (trim + lowercase) and unique across all role-specific collections;
 * uniqueness is enforced at provisioning/update time by the trusted backend.
 * Firebase Auth itself only accepts email+password, so the client uses
 * the resolved email for the actual sign-in.
 */

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";

export interface ResolveUsernameRequest {
  username?: string;
  identifier?: string;
}

export interface ResolveUsernameResponse {
  email: string;
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_COLLECTIONS = ["admins", "principals", "teachers", "students"];

export const resolveUsername = onCall<ResolveUsernameRequest>(
  async (request): Promise<ResolveUsernameResponse> => {
    const generic = (): never => {
      throw new HttpsError("unauthenticated", "Invalid username or password.");
    };

    const raw = String(request.data?.username ?? request.data?.identifier ?? "")
      .trim()
      .toLowerCase();
    if (!raw) generic();

    if (raw.includes("@")) {
      if (!EMAIL_REGEX.test(raw)) generic();
      return { email: raw };
    }

    if (!USERNAME_REGEX.test(raw)) generic();

    // Check all role-specific collections for the username.
    let email: string | null = null;
    for (const collection of ["admins", "principals", "teachers", "students"]) {
      const snap = await adminDb.collection(collection).where("username", "==", raw).limit(1).get();
      if (!snap.empty) {
        const emailCandidate = snap.docs[0].data()?.email;
        if (emailCandidate && typeof emailCandidate === "string" && emailCandidate.trim() !== "") {
          email = emailCandidate.trim().toLowerCase();
          break;
        }
      }
    }

    if (!email) generic();

    return { email: email! };
  },
);
