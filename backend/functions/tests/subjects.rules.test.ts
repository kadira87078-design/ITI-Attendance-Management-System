/**
 * Firestore Security Rules tests for the subjects collection (emulator only).
 * Skipped unless both emulator host env vars are set. Subject mutations are
 * audited trusted-backend operations only: all direct client
 * creates/updates are denied by rule. Reads: PRINCIPAL all; TEACHER only
 * subjects in an assigned trade; STUDENT none.
 * Fixtures (hybrid-rules-* users, RULESU* trade/subjects) are left in place.
 */
import * as admin from "firebase-admin";

const PROJECT_ID = "iti-attendance-system-dd901";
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
let student: RuleUser;
let tradeCode: string;
let otherTradeCode: string;
let subjectCode: string;
let otherSubjectCode: string;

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

async function createRuleUser(role: string): Promise<RuleUser> {
  const email = `hybrid-subjects-${role.toLowerCase()}-${RUN_ID}@test.local`;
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

async function seedTrade(code: string): Promise<void> {
  await adminDb.collection("trades").doc(code).set({
    code,
    name: `Rules Subject Trade ${code}`,
    fullName: `Rules Subject Trade ${code}`,
    level: "SR",
    capacity: 10,
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function seedSubject(code: string, tradeId: string): Promise<void> {
  await adminDb.collection("subjects").doc(code).set({
    code,
    name: `Subject ${code}`,
    tradeId,
    classBatchId: "",
    level: "General",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

describeE("subjects firestore.rules (emulator)", () => {
  beforeAll(async () => {
    if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT_ID });
    adminAuth = admin.auth();
    adminDb = admin.firestore();

    principal = await createRuleUser("PRINCIPAL");
    assignedTeacher = await createRuleUser("TEACHER");
    student = await createRuleUser("STUDENT");

    tradeCode = `RULESU${RUN_ID.toUpperCase()}`.slice(0, 20);
    otherTradeCode = `RULESV${RUN_ID.toUpperCase()}`.slice(0, 20);
    subjectCode = `${tradeCode}101`;
    otherSubjectCode = `${otherTradeCode}101`;
    await seedTrade(tradeCode);
    await seedTrade(otherTradeCode);
    await seedSubject(subjectCode, tradeCode);
    await seedSubject(otherSubjectCode, otherTradeCode);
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

  it("allows principal to list subjects", async () => {
    expect(await fsStatus("GET", "/subjects", principal.token)).toBe(200);
  });

  it("allows assigned teacher to read own-trade subject, denies other-trade subject", async () => {
    expect(await fsStatus("GET", `/subjects/${subjectCode}`, assignedTeacher.token)).toBe(200);
    expect(await fsStatus("GET", `/subjects/${otherSubjectCode}`, assignedTeacher.token)).toBe(403);
  });

  it("denies student subject reads", async () => {
    expect(await fsStatus("GET", `/subjects/${subjectCode}`, student.token)).toBe(403);
    expect(await fsStatus("GET", "/subjects", student.token)).toBe(403);
  });

  it("denies unauthenticated subject reads", async () => {
    expect(await fsStatus("GET", `/subjects/${subjectCode}`, null)).toBe(403);
  });

  it("denies direct subject create for principal/teacher/student", async () => {
    const code = `${subjectCode}X`;
    const body = {
      fields: {
        code: { stringValue: code },
        name: { stringValue: "Hijacked Subject" },
        tradeId: { stringValue: tradeCode },
        classBatchId: { stringValue: "" },
        level: { stringValue: "General" },
        status: { stringValue: "ACTIVE" },
      },
    };
    for (const token of [principal.token, assignedTeacher.token, student.token, null]) {
      expect(await fsStatus("POST", `/subjects?documentId=${code}`, token, body)).toBe(403);
    }
  });

  it("denies direct subject update for principal/teacher/student (audited backend only)", async () => {
    const body = { fields: { name: { stringValue: "Hijacked" } } };
    for (const token of [principal.token, assignedTeacher.token, student.token]) {
      expect(await fsStatus("PATCH", `/subjects/${subjectCode}`, token, body)).toBe(403);
    }
  });
});
