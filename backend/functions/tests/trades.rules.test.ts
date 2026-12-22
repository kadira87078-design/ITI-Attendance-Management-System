/**
 * Firestore Security Rules tests for the trades collection (emulator only).
 *
 * These tests are SKIPPED unless both emulator host env vars point at the
 * local suites, e.g.:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
 *     npx jest tests/trades.rules.test.ts --runInBand
 *
 * Design under test (all direct client mutations are denied by rule;
 * create/update intentionally go through the audited trusted backend):
 *  - ACTIVE users of any role may read/list trades.
 *  - INACTIVE users and unauthenticated callers may not.
 *  - Direct creates/updates are denied for PRINCIPAL, TEACHER, STUDENT
 *    and unauthenticated callers.
 *
 * Fixtures are uniquely named hybrid-rules-* users/trades created in the
 * emulator for this run and intentionally left in place (no reset/delete).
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

interface RuleUser {
  uid: string;
  email: string;
  token: string;
}

let adminAuth: admin.auth.Auth;
let adminDb: admin.firestore.Firestore;
let principal: RuleUser;
let teacher: RuleUser;
let student: RuleUser;
let inactivePrincipal: RuleUser;
let tradeCode: string;

async function signIn(email: string, password: string): Promise<string> {
  const res = await fetch(`${AUTH_BASE}/accounts:signInWithPassword?key=fake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error(`sign-in failed for ${email}: HTTP ${res.status}`);
  return body.idToken;
}

async function createRuleUser(
  role: string,
  status: string,
): Promise<RuleUser> {
  const email = `hybrid-trades-${role.toLowerCase()}-${RUN_ID}-${status.toLowerCase()}@test.local`;
  const password = "Passw0rd!123";
  const created = await adminAuth.createUser({ email, password, emailVerified: true });
  await adminAuth.setCustomUserClaims(created.uid, { role });
  await adminDb.collection("users").doc(created.uid).set({
    uid: created.uid,
    email,
    name: `Hybrid Rules ${role}`,
    role,
    status,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  // Reconciled rules: profileActive() reads the role collection
  // (admins/Principals/Teachers/Students) isActive boolean.
  const roleCollection = { ADMIN: "admins", PRINCIPAL: "Principals", TEACHER: "Teachers", STUDENT: "Students" }[role];
  if (roleCollection) {
    await adminDb.collection(roleCollection).doc(created.uid).set({
      uid: created.uid,
      email,
      name: `Hybrid Rules ${role}`,
      role,
      isActive: status === "ACTIVE",
      tradeId: "",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  return { uid: created.uid, email, token: await signIn(email, password) };
}

interface FsResult {
  status: number;
  text: string;
}

async function fsCall(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<FsResult> {
  const res = await fetch(`${FS_BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, text: await res.text() };
}

function tradeFields(code: string): unknown {
  return {
    fields: {
      code: { stringValue: code },
      name: { stringValue: "Rules Trade" },
      fullName: { stringValue: "Rules Trade" },
      level: { stringValue: "SR" },
      capacity: { integerValue: "10" },
      status: { stringValue: "ACTIVE" },
    },
  };
}

describeE("trades firestore.rules (emulator)", () => {
  beforeAll(async () => {
    if (admin.apps.length === 0) {
      admin.initializeApp({ projectId: PROJECT_ID });
    }
    adminAuth = admin.auth();
    adminDb = admin.firestore();

    principal = await createRuleUser("PRINCIPAL", "ACTIVE");
    teacher = await createRuleUser("TEACHER", "ACTIVE");
    student = await createRuleUser("STUDENT", "ACTIVE");
    inactivePrincipal = await createRuleUser("PRINCIPAL", "INACTIVE");

    tradeCode = `RULETD${RUN_ID.toUpperCase()}`.slice(0, 20);
    await adminDb.collection("trades").doc(tradeCode).set({
      code: tradeCode,
      name: "Rules Trade",
      fullName: "Rules Trade",
      level: "SR",
      capacity: 10,
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterAll(async () => {
    await admin.app().delete();
  });

  it("allows ACTIVE principal/teacher/student to list trades", async () => {
    for (const user of [principal, teacher, student]) {
      const res = await fsCall("GET", "/trades", user.token);
      expect(res.status).toBe(200);
    }
    const list = await fsCall("GET", "/trades", principal.token);
    expect(list.text).toContain(tradeCode);
  });

  it("denies listing to INACTIVE users", async () => {
    const res = await fsCall("GET", "/trades", inactivePrincipal.token);
    expect(res.status).toBe(403);
  });

  it("denies unauthenticated listing", async () => {
    const res = await fsCall("GET", "/trades", null);
    expect(res.status).toBe(403);
  });

  it("denies direct create for principal, teacher, student and anonymous", async () => {
    const code = `${tradeCode}X`;
    for (const token of [principal.token, teacher.token, student.token, null]) {
      const res = await fsCall(
        "POST",
        `/trades?documentId=${code}`,
        token,
        tradeFields(code),
      );
      expect(res.status).toBe(403);
    }
  });

  it("denies direct update for principal, teacher and student (audited backend only)", async () => {
    const body = { fields: { name: { stringValue: "Hijacked" } } };
    for (const token of [principal.token, teacher.token, student.token]) {
      const res = await fsCall("PATCH", `/trades/${tradeCode}`, token, body);
      expect(res.status).toBe(403);
    }
  });

  it("accepts legacy profile status 'ACTIVE' (no isActive) for role-active access", async () => {
    // Regression: pre-Phase5 profile documents use status: "ACTIVE"
    // instead of the isActive: true boolean. The rules profileActive()
    // must accept the legacy format so such users are treated as ACTIVE.
    const legacyEmail = `hybrid-trades-legacy-${RUN_ID}@test.local`;
    const legacyPassword = "Passw0rd!123";
    const legacyCreated = await adminAuth.createUser({
      email: legacyEmail,
      password: legacyPassword,
      emailVerified: true,
    });
    await adminAuth.setCustomUserClaims(legacyCreated.uid, { role: "STUDENT" });
    const legacyToken = await signIn(legacyEmail, legacyPassword);
    await adminDb.collection("Students").doc(legacyCreated.uid).set({
      uid: legacyCreated.uid,
      email: legacyEmail,
      name: "Legacy Rules Student",
      status: "ACTIVE", // legacy format: no isActive field
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const res = await fsCall("GET", "/trades", legacyToken);
    expect(res.status).toBe(200);
  });
});
