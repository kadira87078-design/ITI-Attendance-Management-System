"use strict";

// Application-level rate limiting (in-memory fixed windows, no external
// dependency). Policies are route-specific because legitimate traffic
// shapes differ wildly:
//
// - sensitive (the public login helper `resolveUsername`): low limit to
//   blunt credential-stuffing/enumeration assist. 15/min/IP is far above
//   any human typing speed but stops automated probing.
// - sync (device/Excel sync endpoints): device-key authenticated and
//   bursty by design (a full-day Excel sync can fire hundreds of chunked
//   requests in a minute from one office PC), so the limit is set very
//   high — its purpose is flood protection, not throttling real syncs.
// - general (/call/* authenticated operations): 300/min/IP is ~30x a
//   heavy dashboard session (a page load issues ~10 calls), so legitimate
//   multi-user use behind one NAT is unaffected while runaway loops and
//   credential attacks are cut off.
// - health: generous limit for platform probes.
//
// Exceeding a limit returns a generic 429 RESOURCE_EXHAUSTED envelope.
// Nothing sensitive is logged (no bodies, tokens, or student data); the
// limiter keys are IP + category only. State is per-process memory: on
// Render's single instance that is exact; a future multi-instance deploy
// would need a shared store (documented residual risk).

const CATEGORIES = {
  sensitive: { limit: 15, windowMs: 60_000 },
  sync: { limit: 3000, windowMs: 60_000 },
  general: { limit: 300, windowMs: 60_000 },
  health: { limit: 600, windowMs: 60_000 },
};

const SYNC_ENDPOINTS = new Set([
  "syncAttendance",
  "previewSyncMapping",
  "syncStudentMaster",
  "previewStudentMasterSync",
  "authenticateDevice",
  "receiveRfidEvent",
  "processMachineAttendance",
]);

const SENSITIVE_ENDPOINTS = new Set([
  "resolveUsername",
  // ADMIN password reset via email OTP (request / verify / complete).
  "requestAdminPasswordReset",
  "verifyAdminPasswordResetOtp",
  "completeAdminPasswordReset",
]);

function classifyRequest(pathname, endpointName) {
  if (pathname === "/health" || pathname === "/") return "health";
  if (endpointName && SENSITIVE_ENDPOINTS.has(endpointName)) return "sensitive";
  if (endpointName && SYNC_ENDPOINTS.has(endpointName)) return "sync";
  return "general";
}

function createRateLimiter({ now = () => Date.now(), limits = CATEGORIES } = {}) {
  const buckets = new Map();

  function hit(key, category, at = now()) {
    const cfg = limits[category] || limits.general;
    const bucketKey = `${category}:${key}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket || at - bucket.windowStart >= cfg.windowMs) {
      bucket = { windowStart: at, count: 0 };
      buckets.set(bucketKey, bucket);
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= cfg.limit,
      remaining: Math.max(0, cfg.limit - bucket.count),
      resetMs: bucket.windowStart + cfg.windowMs - at,
    };
  }

  function middleware(req, res, next) {
    const urlPath = String((req && (req.path || req.url)) || "").split("?")[0];
    const match = urlPath.match(/\/call\/([^/]+)$/);
    const endpointName = match ? match[1] : null;
    const category = classifyRequest(urlPath, endpointName);
    const key = (req && (req.ip || (req.headers && req.headers["x-forwarded-for"]) || "unknown")) || "unknown";
    const verdict = hit(String(key).split(",")[0].trim(), category);
    if (!verdict.allowed) {
      res.status(429).json({
        error: {
          status: "RESOURCE_EXHAUSTED",
          message: "Too many requests. Please retry later.",
        },
      });
      return;
    }
    if (typeof next === "function") next();
  }

  return { hit, middleware, _buckets: buckets };
}

const defaultLimiter = createRateLimiter();

module.exports = {
  CATEGORIES,
  SYNC_ENDPOINTS,
  classifyRequest,
  createRateLimiter,
  rateLimitMiddleware: defaultLimiter.middleware,
};
