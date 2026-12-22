/**
 * Firestore Security Rules tests for the students collection (emulator only).
 * Skipped unless both emulator host env vars are set. Covers: own-profile
 * reads, cross-student denial, denied client self-edits (profile/contact
 * writes are server-only via updateOwnProfile), forbidden trade/status
 * changes, principal list, unassigned-teacher denial, and unauthenticated
 * denial.
 * Fixtures (hybrid-rules-* users, RULES* students) are left in place.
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
let studentA: RuleUser;
let studentB: RuleUser;
let teacher: RuleUser;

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
  const email = `hybrid-students-${label}-${RUN_ID}@test.local`;
  const created = await adminAuth.createUser({ email, password: PASSWORD, emailVerified: true });
  await adminAuth.setCustomUserClaims(created.uid, { role });
  await adminDb.collection("users").doc(created.uid).set({
    uid: created.uid,
    email,
    name: `Hybrid Rules ${role} ${label}`,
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
      name: `Hybrid Rules ${role} ${label}`,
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

function stringFields(obj: Record<string, string>): unknown {
  return {
    fields: Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, { stringValue: v }]),
    ),
  };
}

describeE("students firestore.rules (emulator)", () => {
  beforeAll(async () => {
    if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT_ID });
    adminAuth = admin.auth();
    adminDb = admin.firestore();

    principal = await createRuleUser("PRINCIPAL", "principal");
    studentA = await createRuleUser("STUDENT", "student-a");
    studentB = await createRuleUser("STUDENT", "student-b");
    teacher = await createRuleUser("TEACHER", "teacher");

    const stamp = RUN_ID.toUpperCase();
    await adminDb.collection("students").doc(studentA.uid).set({
      uid: studentA.uid,
      name: "Rules Student A",
      email: studentA.email,
      rollNumber: `RULESA${stamp}`.slice(0, 20),
      tradeId: "RULEST",
      batchId: "RULESB",
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await adminDb.collection("students").doc(studentB.uid).set({
      uid: studentB.uid,
      name: "Rules Student B",
      email: studentB.email,
      rollNumber: `RULESB${stamp}`.slice(0, 20),
      tradeId: "RULEST",
      batchId: "RULESB",
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterAll(async () => {
    await admin.app().delete();
  });

  it("allows a student to read their own profile and denies another student's", async () => {
    expect(await fsStatus("GET", `/students/${studentA.uid}`, studentA.token)).toBe(200);
    expect(await fsStatus("GET", `/students/${studentB.uid}`, studentA.token)).toBe(403);
  });

  it("allows principal to list students", async () => {
    expect(await fsStatus("GET", "/students", principal.token)).toBe(200);
  });

  it("denies an unassigned teacher reading a student", async () => {
    expect(await fsStatus("GET", `/students/${studentA.uid}`, teacher.token)).toBe(403);
  });

  it("denies unauthenticated student reads", async () => {
    expect(await fsStatus("GET", `/students/${studentA.uid}`, null)).toBe(403);
  });

  it("denies student direct self-edit of profile/contact fields (Fix E/F)", async () => {
    const body = stringFields({
      phone: "9999999999",
      dateOfBirth: "2010-05-17",
      parentGuardianPhone: "8888888888",
    });
    const path =
      `/students/${studentA.uid}` +
      `?updateMask.fieldPaths=phone&updateMask.fieldPaths=dateOfBirth&updateMask.fieldPaths=parentGuardianPhone`;
    // Profile writes must go through the role-checked updateOwnProfile
    // callable so phone normalization/uniqueness cannot be bypassed.
    expect(await fsStatus("PATCH", path, studentA.token, body)).toBe(403);
  });

  it("denies student self-edit of tradeId and status", async () => {
    const tradePath = `/students/${studentA.uid}?updateMask.fieldPaths=tradeId`;
    expect(
      await fsStatus("PATCH", tradePath, studentA.token, stringFields({ tradeId: "HACKED" })),
    ).toBe(403);
    const statusPath = `/students/${studentA.uid}?updateMask.fieldPaths=status`;
    expect(
      await fsStatus("PATCH", statusPath, studentA.token, stringFields({ status: "INACTIVE" })),
    ).toBe(403);
  });

  it("denies student creating a student document directly", async () => {
    const body = stringFields({ name: "Hijacked", rollNumber: "HACK1" });
    expect(
      await fsStatus("POST", `/students?documentId=${studentA.uid}X`, studentA.token, body),
    ).toBe(403);
  });
});
