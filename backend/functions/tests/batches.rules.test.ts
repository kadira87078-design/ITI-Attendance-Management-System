/**
 * Firestore Security Rules tests for the batches collection (emulator only).
 * Skipped unless both emulator host env vars are set. Batch mutations are
 * audited trusted-backend operations only: all direct client creates/updates
 * are denied by rule. Reads: PRINCIPAL all; TEACHER only batches in an
 * assigned trade or explicitly assigned batch; STUDENT none.
 * Fixtures (hybrid-rules-* users, RULEB* trade/batch) are left in place.
 */
import * as admin from "firebase-admin";

const PROJECT_ID = process.env.RULES_TEST_PROJECT_ID || "iti-attendance-system-dd901";
const EMULATOR_ON = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST,
);
const describeE = EMULATOR_ON ? describe : describe.skip;

jest.setTimeout(60000);

const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const authHost = String(process.env.FIREBASE_AUTH_EMULATOR_HOST || "").replace(
  /^https?:\/\//,
  "",
);
const AUTH_BASE = `http://${authHost}/identitytoolkit.googleapis.com/v1`;
const RUN_ID = Date.now().toString(36);
const PASSWORD = "Passw0rd!123";

interface RuleUser {
  uid: string;
  email: string;
  token: string;
}

let adminAuth: admin.auth.Auth;
let adminDb: admin.firestore.Firestore;
let principal: RuleUser;
let assignedTeacher: RuleUser;
let unassignedTeacher: RuleUser;
let student: RuleUser;
let tradeCode: string;
let batchId: string;

async function signIn(email: string): Promise<string> {
  const res = await fetch(`${AUTH_BASE}/accounts:signInWithPassword?key=fake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }),
  });
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error(`sign-in failed for ${email}: HTTP ${res.status}`);
  return body.idToken;
}

async function createRuleUser(role: string, label: string): Promise<RuleUser> {
  const email = `hybrid-batches-${label}-${RUN_ID}@test.local`;
  const created = await adminAuth.createUser({
    email,
    password: PASSWORD,
    emailVerified: true,
  });
  await adminAuth.setCustomUserClaims(created.uid, { role });
  await adminDb.collection("users").doc(created.uid).set({
    uid: created.uid,
    email,
    name: `Hybrid Rules ${role}`,
    role,
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  // Reconciled rules: profileActive() reads the role collection.
  const roleCollection = { ADMIN: "admins", PRINCIPAL: "Principals", TEACHER: "Teachers", STUDENT: "Students" }[role];
  if (roleCollection) {
    await adminDb.collection(roleCollection).doc(created.uid).set({
      uid: created.uid,
      email,
      name: `Hybrid Rules ${role}`,
      role,
      isActive: true,
      tradeId: "",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  return { uid: created.uid, email, token: await signIn(email) };
}

async function fsStatus(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<number> {
  const res = await fetch(`${FS_BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  await res.text();
  return res.status;
}

describeE("batches firestore.rules (emulator)", () => {
  beforeAll(async () => {
    if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT_ID });
    adminAuth = admin.auth();
    adminDb = admin.firestore();

    principal = await createRuleUser("PRINCIPAL", "principal");
    assignedTeacher = await createRuleUser("TEACHER", "teacher-assigned");
    unassignedTeacher = await createRuleUser("TEACHER", "teacher-unassigned");
    student = await createRuleUser("STUDENT", "student");

    tradeCode = `RULEBT${RUN_ID.toUpperCase()}`.slice(0, 20);
    batchId = `${tradeCode}_BATCH`;
    await adminDb.collection("trades").doc(tradeCode).set({
      code: tradeCode,
      name: "Rules Batch Trade",
      fullName: "Rules Batch Trade",
      level: "SR",
      capacity: 10,
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await adminDb.collection("batches").doc(batchId).set({
      name: "Rules Batch",
      tradeId: tradeCode,
      academicYear: "2026-2027",
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await adminDb
      .collection("teacher_assignments")
      .doc(`trade_${assignedTeacher.uid}_${tradeCode}`)
      .set({
        teacherUid: assignedTeacher.uid,
        tradeId: tradeCode,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
  });

  afterAll(async () => {
    await admin.app().delete();
  });

  // Reconciled rules: batches are a legacy collection with no client
  // match block (deny by default); access is backend-only.
  it("denies principal batch listing (backend-only collection)", async () => {
    expect(await fsStatus("GET", "/batches", principal.token)).toBe(403);
  });

  it("denies assigned and unassigned teachers direct batch reads", async () => {
    expect(await fsStatus("GET", `/batches/${batchId}`, assignedTeacher.token)).toBe(403);
    expect(await fsStatus("GET", `/batches/${batchId}`, unassignedTeacher.token)).toBe(403);
  });

  it("denies student batch reads", async () => {
    expect(await fsStatus("GET", `/batches/${batchId}`, student.token)).toBe(403);
    expect(await fsStatus("GET", "/batches", student.token)).toBe(403);
  });

  it("denies unauthenticated batch reads", async () => {
    expect(await fsStatus("GET", `/batches/${batchId}`, null)).toBe(403);
  });

  it("denies direct batch create for principal/teacher/student", async () => {
    const body = {
      fields: {
        name: { stringValue: "Hijacked Batch" },
        tradeId: { stringValue: tradeCode },
        academicYear: { stringValue: "2026-2027" },
        status: { stringValue: "ACTIVE" },
      },
    };
    for (const token of [principal.token, assignedTeacher.token, student.token, null]) {
      expect(await fsStatus("POST", `/batches?documentId=${batchId}X`, token, body)).toBe(403);
    }
  });

  it("denies direct batch update for principal/teacher/student (audited backend only)", async () => {
    const body = { fields: { name: { stringValue: "Hijacked" } } };
    for (const token of [principal.token, assignedTeacher.token, student.token]) {
      expect(await fsStatus("PATCH", `/batches/${batchId}`, token, body)).toBe(403);
    }
  });
});
