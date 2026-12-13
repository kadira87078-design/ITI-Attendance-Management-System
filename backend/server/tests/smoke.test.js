"use strict";
/**
 * Smoke tests for the external backend HTTP envelope (no Firestore writes).
 * Skipped unless BACKEND_SMOKE_URL points at a running server, e.g.:
 *   $env:BACKEND_SMOKE_URL = "http://127.0.0.1:8081"; npm.cmd test
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const BASE = process.env.BACKEND_SMOKE_URL || "";
const describeSmoke = BASE ? describe : describe.skip;

describeSmoke("backend HTTP smoke (BACKEND_SMOKE_URL set)", () => {
  it("GET /health returns ok", async () => {
    const res = await fetch(`${BASE}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ok");
    assert.equal(body.checks.firestore, "reachable");
  });

  it("POST /call/createTrade without a token is 401 unauthenticated", async () => {
    const res = await fetch(`${BASE}/call/createTrade`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { code: "SMOKE1", name: "Smoke" } }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error.status, "UNAUTHENTICATED");
  });

  it("unknown function name is 404 NOT_FOUND", async () => {
    const res = await fetch(`${BASE}/call/doesNotExist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: {} }),
    });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error.status, "NOT_FOUND");
  });

  it("CORS preflight from an allowed origin returns 204 with ACAO", async () => {
    const res = await fetch(`${BASE}/call/createTrade`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "http://127.0.0.1:5173");
  });
});
