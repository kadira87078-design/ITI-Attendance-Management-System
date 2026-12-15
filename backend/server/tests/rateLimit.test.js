"use strict";

/**
 * Unit tests for the Express rate limiter: route classification, fixed
 * window accounting, per-IP/per-category isolation, window reset, sync
 * burst headroom, and the 429 envelope shape (no sensitive data).
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { CATEGORIES, classifyRequest, createRateLimiter } = require("../src/rateLimit");

describe("classifyRequest", () => {
  it("classifies health, sensitive, sync and general routes", () => {
    assert.equal(classifyRequest("/health", null), "health");
    assert.equal(classifyRequest("/", null), "health");
    assert.equal(classifyRequest("/call/resolveUsername", "resolveUsername"), "sensitive");
    for (const name of ["syncAttendance", "syncStudentMaster", "receiveRfidEvent", "processMachineAttendance", "authenticateDevice"]) {
      assert.equal(classifyRequest(`/call/${name}`, name), "sync", name);
    }
    assert.equal(classifyRequest("/call/listStudents", "listStudents"), "general");
    assert.equal(classifyRequest("/call/permanentDeleteStudent", "permanentDeleteStudent"), "general");
  });

  it("sync limit is far above sensitive/general (burst-safe)", () => {
    assert.ok(CATEGORIES.sync.limit >= 1000);
    assert.ok(CATEGORIES.sensitive.limit <= 60);
    assert.ok(CATEGORIES.general.limit >= 100);
  });
});

describe("createRateLimiter.hit", () => {
  it("allows up to the limit then blocks within the window", () => {
    let now = 1_000_000;
    const limiter = createRateLimiter({ now: () => now });
    for (let i = 0; i < CATEGORIES.sensitive.limit; i++) {
      assert.equal(limiter.hit("203.0.113.1", "sensitive").allowed, true, `hit ${i + 1}`);
    }
    const blocked = limiter.hit("203.0.113.1", "sensitive");
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.resetMs > 0);

    // A different IP has its own bucket.
    assert.equal(limiter.hit("203.0.113.2", "sensitive").allowed, true);
    // A different category has its own bucket.
    assert.equal(limiter.hit("203.0.113.1", "general").allowed, true);

    // After the window expires, requests are allowed again.
    now += CATEGORIES.sensitive.windowMs;
    assert.equal(limiter.hit("203.0.113.1", "sensitive").allowed, true);
  });

  it("sync bursts well beyond general limits are allowed", () => {
    const limiter = createRateLimiter({ now: () => 5_000_000 });
    for (let i = 0; i < 500; i++) {
      assert.equal(limiter.hit("192.0.2.10", "sync").allowed, true, `sync hit ${i + 1}`);
    }
  });
});

describe("rate limit middleware", () => {
  function mockRes() {
    return {
      statusCode: null,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
  }

  it("passes requests under the limit and returns generic 429 over it", () => {
    const limiter = createRateLimiter({ now: () => 9_000_000 });
    let nextCalls = 0;
    const next = () => { nextCalls += 1; };
    for (let i = 0; i < CATEGORIES.sensitive.limit; i++) {
      const res = mockRes();
      limiter.middleware({ path: "/call/resolveUsername", ip: "198.51.100.7", headers: {} }, res, next);
      assert.equal(res.statusCode, null);
    }
    assert.equal(nextCalls, CATEGORIES.sensitive.limit);

    const res = mockRes();
    limiter.middleware({ path: "/call/resolveUsername", ip: "198.51.100.7", headers: {} }, res, next);
    assert.equal(nextCalls, CATEGORIES.sensitive.limit);
    assert.equal(res.statusCode, 429);
    assert.equal(res.body.error.status, "RESOURCE_EXHAUSTED");
    assert.ok(!JSON.stringify(res.body).includes("198.51.100.7"));
  });
});
