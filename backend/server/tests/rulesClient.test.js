"use strict";

/**
 * Firestore Security Rules client-side regression tests (Task 2).
 *
 * These run against the LOCAL emulator only and use real Firebase Auth ID
 * tokens + the Firestore REST API, so Security Rules are actually enforced
 * (unlike Admin SDK calls, which bypass rules). They are opt-in because
 * they need a running emulator and fixture credentials:
 *
 *   $env:RULES_ITEST = "1"
 *   $env:RULES_ITEST_ADMIN_PASSWORD = "..."      (fixture accounts below)
 *   $env:RULES_ITEST_PRINCIPAL_PASSWORD = "..."
 *   $env:RULES_ITEST_TEACHER_FITS_PASSWORD = "..."
 *   $env:RULES_ITEST_TEACHER_RACS_PASSWORD = "..."
 *   $env:RULES_ITEST_STUDENT_PASSWORD = "..."
 *   npm test
 *
 * Without RULES_ITEST=1 (or missing fixture passwords) the suite is skipped
 * so the default unit-test run stays hermetic.
 */

const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");

const AUTH_BASE = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const FS_BASE =
  "http://127.0.0.1:8080/v1/projects/demo-iti/databases/(default)/documents";

const enabled =
  process.env.RULES_ITEST === "1" &&
  process.env.RULES_ITEST_ADMIN_PASSWORD &&
  process.env.RULES_ITEST_PRINCIPAL_PASSWORD &&
  process.env.RULES_ITEST_TEACHER_FITS_PASSWORD &&
  process.env.RULES_ITEST_TEACHER_RACS_PASSWORD &&
  process.env.RULES_ITEST_STUDENT_PASSWORD;

async function signIn(email, password) {
  const host = AUTH_BASE.replace(/^https?:\/\//, "");
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  const body = await res.json();
  if (!body.idToken) throw new Error(`sign-in failed for ${email} (${res.status})`);
  return { token: body.idToken, uid: body.localId };
}

async function fsReq(token, method, path, body) {
  const res = await fetch(`${FS_BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.status;
}

const fields = (obj) => ({
  fields: Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [k, { stringValue: String(v) }]),
  ),
});

const docPath = (doc) => doc.name.split("/documents/")[1];
const docFields = (doc) =>
  Object.fromEntries(
    Object.entries(doc.fields || {}).map(([k, v]) => [k, v.stringValue ?? v.integerValue ?? null]),
  );

describe("Firestore rules (client SDK, emulator)", { skip: !enabled }, () => {
  const fx = {};

  before(async () => {
    fx.admin = await signIn("admin.e2e@test.local", process.env.RULES_ITEST_ADMIN_PASSWORD);
    fx.principal = await signIn(
      "principal.ui@test.local",
      process.env.RULES_ITEST_PRINCIPAL_PASSWORD,
    );
    fx.teacherFits = await signIn("fits2035@lmit.edu", process.env.RULES_ITEST_TEACHER_FITS_PASSWORD);
    fx.teacherRacs = await signIn("racs2036@lmit.edu", process.env.RULES_ITEST_TEACHER_RACS_PASSWORD);
    fx.student = await signIn("777fits@lmit.edu", process.env.RULES_ITEST_STUDENT_PASSWORD);

    const list = async (collection, pageSize = 100) => {
      const res = await fetch(`${FS_BASE}/${collection}?pageSize=${pageSize}`, {
        headers: { Authorization: `Bearer ${fx.admin.token}` },
      });
      const body = await res.json();
      return (body.documents || []).map((d) => ({ path: docPath(d), ...docFields(d) }));
    };
    fx.users = await list("users");
    fx.students = await list("students");
    fx.teachers = await list("teachers");
    fx.attendance = await list("attendance_records");
    fx.student777 = fx.students.find((s) => s.rollNumber === "777");
    fx.studentRacs = fx.students.find((s) => s.tradeId === "RACS");
    fx.studentFits = fx.students.find((s) => s.tradeId === "FITS" && s.rollNumber !== "777");
    fx.attendanceFits = fx.attendance.find((r) => {
      const stu = fx.students.find((s) => s.uid === r.studentUid);
      return stu && stu.tradeId === "FITS";
    });
    fx.attendanceRacs = fx.attendance.find((r) => {
      const stu = fx.students.find((s) => s.uid === r.studentUid);
      return stu && stu.tradeId === "RACS";
    });
    // Another student's record (never the signed-in student's own, whose
    // discovery order depends on fixture creation sequence).
    fx.attendanceOther = fx.attendance.find((r) => r.studentUid && r.studentUid !== fx.student.uid);
  });

  it("fixtures discovered (admin, principal, both teachers, students)", () => {
    assert.ok(fx.student777, "student 777 fixture");
    assert.ok(fx.studentFits, "other FITS student fixture");
    assert.ok(fx.teacherFits.uid && fx.teacherRacs.uid, "teacher fixtures");
  });

  it("ADMIN: reads users/students/audit, writes stay backend-only, no device secrets", async () => {
    assert.equal(await fsReq(fx.admin.token, "GET", `/users/${fx.student777.uid}`), 200);
    assert.equal(await fsReq(fx.admin.token, "GET", `/students?pageSize=5`), 200);
    assert.equal(await fsReq(fx.admin.token, "GET", `/audit_logs?pageSize=5`), 200);
    assert.equal(await fsReq(fx.admin.token, "GET", `/device_registrations?pageSize=5`), 403);
    assert.equal(
      await fsReq(fx.admin.token, "PATCH", `/trades/FITS?updateMask.fieldPaths=name`, fields({ name: "Hacked" })),
      403,
    );
    assert.equal(await fsReq(fx.admin.token, "DELETE", `/students/${fx.student777.uid}`), 403);
    assert.equal(
      await fsReq(fx.admin.token, "POST", `/audit_logs?documentId=rules-itest-probe`, fields({ action: "X" })),
      403,
    );
  });

  it("PRINCIPAL: institute-wide reads, every write denied", async () => {
    assert.equal(await fsReq(fx.principal.token, "GET", `/students?pageSize=5`), 200);
    assert.equal(await fsReq(fx.principal.token, "GET", `/teachers?pageSize=5`), 200);
    assert.equal(await fsReq(fx.principal.token, "GET", `/attendance_records?pageSize=5`), 200);
    assert.equal(await fsReq(fx.principal.token, "GET", `/batches?pageSize=5`), 200);
    assert.equal(await fsReq(fx.principal.token, "GET", `/audit_logs?pageSize=5`), 200);
    assert.equal(
      await fsReq(fx.principal.token, "POST", `/trades?documentId=RULESTITEST`, fields({ name: "X" })),
      403,
    );
    assert.equal(
      await fsReq(
        fx.principal.token,
        "PATCH",
        `/students/${fx.student777.uid}?updateMask.fieldPaths=name`,
        fields({ name: "Hacked" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(fx.principal.token, "DELETE", `/batches/BATCH-1`),
      403,
    );
    assert.equal(
      await fsReq(
        fx.principal.token,
        "PATCH",
        `/users/${fx.student777.uid}?updateMask.fieldPaths=status`,
        fields({ status: "INACTIVE" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(
        fx.principal.token,
        "PATCH",
        `/users/${fx.principal.uid}?updateMask.fieldPaths=role`,
        fields({ role: "ADMIN" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(
        fx.principal.token,
        "POST",
        `/attendance_records?documentId=rules-itest-probe`,
        fields({ studentUid: fx.student777.uid, date: "2026-12-15", status: "PRESENT" }),
      ),
      403,
    );
  });

  it("TEACHER (FITS): scoped reads only, other-trade and account writes denied", async () => {
    assert.equal(await fsReq(fx.teacherFits.token, "GET", `/students/${fx.student777.uid}`), 200);
    if (fx.studentRacs) {
      assert.equal(await fsReq(fx.teacherFits.token, "GET", `/students/${fx.studentRacs.uid}`), 403);
    }
    if (fx.attendanceFits) {
      assert.equal(await fsReq(fx.teacherFits.token, "GET", `/${fx.attendanceFits.path}`), 200);
    }
    if (fx.attendanceRacs) {
      assert.equal(await fsReq(fx.teacherFits.token, "GET", `/${fx.attendanceRacs.path}`), 403);
    }
    assert.equal(await fsReq(fx.teacherFits.token, "GET", `/teachers/${fx.teacherRacs.uid}`), 403);
    assert.equal(await fsReq(fx.teacherFits.token, "GET", `/users/${fx.student777.uid}`), 403);
    assert.equal(await fsReq(fx.teacherFits.token, "GET", `/device_registrations?pageSize=5`), 403);
    assert.equal(await fsReq(fx.teacherFits.token, "GET", `/audit_logs?pageSize=5`), 403);
    assert.equal(
      await fsReq(
        fx.teacherFits.token,
        "PATCH",
        `/students/${fx.student777.uid}?updateMask.fieldPaths=name`,
        fields({ name: "Hacked" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(
        fx.teacherFits.token,
        "PATCH",
        `/teachers/${fx.teacherFits.uid}?updateMask.fieldPaths=tradeId`,
        fields({ tradeId: "RACS" }),
      ),
      403,
    );
  });

  it("TEACHER: date-wide attendance list never leaks out-of-scope records", async () => {
    // Unconstrained date-wide lists cannot be evaluated by the per-doc
    // rules (studentUid is not query-constrained), so they must be denied
    // outright — the frontend uses the scoped backend endpoint instead.
    // Regression guard: a permissive list rule must never return other
    // trades' records.
    const sq = await fetch(`${FS_BASE}:runQuery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${fx.teacherFits.token}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "attendance_records" }],
          where: {
            fieldFilter: { field: { fieldPath: "date" }, op: "GREATER_THAN_OR_EQUAL", value: { stringValue: "2026-01-01" } },
          },
          limit: 100,
        },
      }),
    });
    const rows = sq.status === 200 ? (await sq.json()).filter((r) => r.document).map((r) => docFields(r.document)) : [];
    const scopedStudentUids = new Set(
      fx.students.filter((s) => s.tradeId === "FITS").map((s) => s.uid),
    );
    assert.ok(
      sq.status !== 200 || rows.every((r) => scopedStudentUids.has(r.studentUid)),
      `out-of-scope records leaked (status ${sq.status})`,
    );
    assert.ok([200, 403, 409].includes(sq.status), `unexpected status ${sq.status}`);
  });

  it("TEACHER: studentUid-constrained attendance list works for in-scope student", async () => {
    const sq = await fetch(`${FS_BASE}:runQuery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${fx.teacherFits.token}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "attendance_records" }],
          where: {
            fieldFilter: { field: { fieldPath: "studentUid" }, op: "EQUAL", value: { stringValue: fx.student777.uid } },
          },
          limit: 100,
        },
      }),
    });
    assert.equal(sq.status, 200, `constrained list should succeed, got ${sq.status}`);
  });

  it("STUDENT: own reads only, protected-field writes denied", async () => {
    assert.equal(await fsReq(fx.student.token, "GET", `/students/${fx.student.uid}`), 200);
    assert.equal(await fsReq(fx.student.token, "GET", `/users/${fx.student.uid}`), 200);
    assert.equal(await fsReq(fx.student.token, "GET", `/students/${fx.studentFits.uid}`), 403);
    if (fx.attendanceOther) {
      assert.equal(await fsReq(fx.student.token, "GET", `/${fx.attendanceOther.path}`), 403);
    }
    assert.equal(
      await fsReq(
        fx.student.token,
        "PATCH",
        `/students/${fx.student.uid}?updateMask.fieldPaths=tradeId`,
        fields({ tradeId: "RACS" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(
        fx.student.token,
        "PATCH",
        `/users/${fx.student.uid}?updateMask.fieldPaths=role`,
        fields({ role: "PRINCIPAL" }),
      ),
      403,
    );
    assert.equal(
      await fsReq(fx.student.token, "POST", `/students?documentId=rules-itest-probe`, fields({ name: "X" })),
      403,
    );
  });

  it("UNAUTHENTICATED: protected collections denied", async () => {
    assert.notEqual(await fsReq(null, "GET", `/students?pageSize=5`), 200);
    assert.notEqual(await fsReq(null, "GET", `/trades/FITS`), 200);
    assert.notEqual(await fsReq(null, "GET", `/users/${fx.admin.uid}`), 200);
  });
});
