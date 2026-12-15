/**
 * Device authentication Cloud Function.
 *
 * IoT/RFID devices call this to prove their identity before sending events.
 * Device credentials are checked against the `device_registrations` Firestore
 * collection. The function returns a short-lived device session token
 * (opaque identifier) that the device presents with subsequent events.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { randomBytes } from "crypto";

export interface AuthenticateDeviceRequest {
  deviceId: string;
  deviceKey: string;
}

export interface AuthenticateDeviceResponse {
  authenticated: boolean;
  deviceId: string;
  sessionToken: string;
  expiresAt: string;
}

const SESSION_TOKEN_BYTES = 32;
const TOKEN_VALID_FOR_MINUTES = 60;

/**
 * Generates a device session token.
 */
function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString("hex");
}

export const authenticateDevice = onCall<AuthenticateDeviceRequest>(
  async (request): Promise<AuthenticateDeviceResponse> => {
    // ------------------------------------------------------------------
    // 1. Caller must be an authenticated ADMIN managing devices
    //    (PRINCIPAL is read-only in the role hierarchy).
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    if (!hasPermission(caller.role, "iot:manage-devices")) {
      throw new HttpsError("permission-denied", "Insufficient permissions to manage devices.");
    }

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const { deviceId, deviceKey } = request.data;

    if (!deviceId || typeof deviceId !== "string" || deviceId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Device ID is required.");
    }
    if (!deviceKey || typeof deviceKey !== "string") {
      throw new HttpsError("invalid-argument", "Device key is required.");
    }

    // ------------------------------------------------------------------
    // 3. Look up the registered device.
    // ------------------------------------------------------------------
    const deviceDoc = await adminDb.collection("device_registrations").doc(deviceId.trim()).get();
    if (!deviceDoc.exists) {
      throw new HttpsError("not-found", "Device is not registered.");
    }

    const device = deviceDoc.data() as {
      isActive?: boolean;
      deviceKeyHash?: string;
      name?: string;
      location?: string;
    };

    if (!device.isActive) {
      throw new HttpsError("permission-denied", "Device is deactivated.");
    }

    // ------------------------------------------------------------------
    // 4. Verify the device key.
    // ------------------------------------------------------------------
    // Phase 1 stores a plain device key for simplicity. In production this
    // value should be a salted hash compared with a constant-time comparison.
    const keyValid = device.deviceKeyHash === deviceKey;
    if (!keyValid) {
      await logAudit({
        actorUid: caller.uid,
        targetUid: deviceId.trim(),
        action: AuditAction.DEVICE_AUTHENTICATED,
        details: { result: "FAILED", reason: "Invalid device key" },
      });
      throw new HttpsError("permission-denied", "Invalid device key.");
    }

    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + TOKEN_VALID_FOR_MINUTES);
    const sessionToken = generateSessionToken();

    await logAudit({
      actorUid: caller.uid,
      targetUid: deviceId.trim(),
      action: AuditAction.DEVICE_AUTHENTICATED,
      details: { result: "SUCCESS", expiresAt: expiresAt.toISOString() },
    });

    return {
      authenticated: true,
      deviceId: deviceId.trim(),
      sessionToken,
      expiresAt: expiresAt.toISOString(),
    };
  },
);
