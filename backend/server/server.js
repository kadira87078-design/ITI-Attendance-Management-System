"use strict";

// ITI Attendance System — external trusted backend entry point.
//
// Transport contract (callable-compatible):
//   POST /call/:name            { data: {...} }  ->  { result: {...} }
//   POST /:projectId/:region/:name (emulator-style path, params ignored)
//   Authorization: Bearer <Firebase ID token>   (except device-token calls)
//   Errors: { error: { status: "UPPER_SNAKE", message } } with the HTTP
//   status mapped from the callable error code.
//
// CORS is implemented manually (no cors package), per spec.

const express = require("express");
const { rateLimitMiddleware } = require("./src/rateLimit");
const { handlers, healthCheck } = require("./src/handlers");
const {
  HttpError,
  verifyBearer,
  getCallerUser,
  requireRole,
  requirePrincipal,
  requireAdmin,
  requireAdminOrTeacher,
  requireTeacherOrStudent,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
  httpStatusForCode,
  statusStringForCode,
} = require("./src/authz");

const DEFAULT_ALLOWED_ORIGINS =
  "http://127.0.0.1:5173,http://localhost:5173,https://iti-attendance-system-dd901.web.app,https://iti-attendance-system-dd901.firebaseapp.com";

function allowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS;
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
}

// --- Manual CORS -----------------------------------------------------------
function corsMiddleware(req, res, next) {
  const origin = req.headers && req.headers.origin;
  const allowed = allowedOrigins();
  if (origin && (allowed.includes("*") || allowed.includes(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") {
    return res.status(204).send();
  }
  return next();
}

// --- Handler context -------------------------------------------------------
// ctx.uid / ctx.caller are resolved lazily: the Bearer token is verified on
// first use, so device-token-only handlers never touch Firebase Auth.
function createContext(req, data) {
  const authorization =
    (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  const hasBearerToken = /^Bearer\s+/i.test(String(authorization).trim());

  let uidValue = null;
  let uidPromise = null;
  let callerValue;
  let callerPromise = null;
  let callerResolved = false;

  const ctx = {
    req,
    data: data === undefined || data === null ? {} : data,
    hasBearerToken,
    get uid() {
      return uidValue;
    },
    set uid(v) {
      uidValue = v;
    },
    get caller() {
      return callerResolved ? callerValue : null;
    },
    set caller(v) {
      callerValue = v;
      callerResolved = true;
    },
    async getUid() {
      if (uidValue) return uidValue;
      if (!uidPromise) {
        uidPromise = verifyBearer(req).then((uid) => {
          uidValue = uid;
          return uid;
        });
      }
      return uidPromise;
    },
    // Verifies the token (throws unauthenticated when missing/invalid) and
    // resolves the caller user record (null when no profile/role exists).
    async requireCaller() {
      if (callerResolved) return callerValue;
      if (!callerPromise) {
        callerPromise = (async () => {
          const uid = await ctx.getUid();
          const caller = await getCallerUser(uid);
          callerValue = caller;
          callerResolved = true;
          return caller;
        })();
      }
      return callerPromise;
    },
    // Like requireCaller() but never throws for a missing/invalid token;
    // returns null instead. Used by the dual-auth machine endpoint.
    async tryCaller() {
      if (!hasBearerToken) return null;
      try {
        return await ctx.requireCaller();
      } catch {
        return null;
      }
    },
    async requirePrincipal() {
      const caller = await ctx.requireCaller();
      return requirePrincipal(caller);
    },
    async requireAdmin() {
      const caller = await ctx.requireCaller();
      return requireAdmin(caller);
    },
    async requireAdminOrTeacher() {
      const caller = await ctx.requireCaller();
      return requireAdminOrTeacher(caller);
    },
    async requireTeacherOrStudent() {
      const caller = await ctx.requireCaller();
      return requireTeacherOrStudent(caller);
    },
    async requireTeacherOrAbove() {
      const caller = await ctx.requireCaller();
      return requireTeacherOrAbove(caller);
    },
    async requireAnyAuthenticated() {
      const caller = await ctx.requireCaller();
      return requireAnyAuthenticated(caller);
    },
    async requireRole(roles) {
      const caller = await ctx.requireCaller();
      return requireRole(caller, roles);
    },
  };

  return ctx;
}

// --- Error envelope --------------------------------------------------------
function sendError(res, err) {
  if (err instanceof HttpError) {
    const httpStatus = err.statusCode || httpStatusForCode(err.code);
    return res.status(httpStatus).json({
      error: {
        status: statusStringForCode(err.code),
        message: err.message,
      },
    });
  }
  // Some unexpected errors still carry a callable-style code.
  if (err && typeof err === "object" && typeof err.code === "string" && err.code in CODE_SET) {
    const httpStatus = httpStatusForCode(err.code);
    return res.status(httpStatus).json({
      error: {
        status: statusStringForCode(err.code),
        message: err.message || "Internal server error.",
      },
    });
  }
  console.error(err);
  return res.status(500).json({
    error: { status: "INTERNAL", message: "Internal server error." },
  });
}

const CODE_SET = {
  cancelled: true,
  unknown: true,
  "invalid-argument": true,
  "deadline-exceeded": true,
  "not-found": true,
  "already-exists": true,
  "permission-denied": true,
  unauthenticated: true,
  "resource-exhausted": true,
  "failed-precondition": true,
  aborted: true,
  "out-of-range": true,
  unimplemented: true,
  internal: true,
  unavailable: true,
  "data-loss": true,
};

// --- Dispatcher ------------------------------------------------------------
async function dispatch(req, res, name) {
  const handler = handlers[name];
  if (!handler) {
    return res.status(404).json({
      error: { status: "NOT_FOUND", message: "Function not found." },
    });
  }

  const rawBody = req.body && typeof req.body === "object" ? req.body : {};
  let data;
  if (Object.prototype.hasOwnProperty.call(rawBody, "data")) {
    data = rawBody.data;
  } else {
    // Tolerate an unwrapped body (some clients/tests post fields directly).
    data = rawBody;
  }
  if (data === null || data === undefined) {
    data = {};
  }

  const ctx = createContext(req, data);

  try {
    const result = await handler(ctx);

    if (name === "healthCheck") {
      const health = result || (await healthCheck());
      const httpStatus = health.status === "ok" ? 200 : 503;
      // Carry the health fields both at top level and under `result` so raw
      // health probes and callable-envelope clients both work.
      return res.status(httpStatus).json({ ...health, result: health });
    }

    return res.status(200).json({ result: result === undefined ? {} : result });
  } catch (err) {
    return sendError(res, err);
  }
}

function methodNotAllowed(req, res) {
  return res.status(405).json({
    error: { status: "METHOD_NOT_ALLOWED", message: "Method not allowed." },
  });
}

// --- App -------------------------------------------------------------------
const app = express();
app.disable("x-powered-by");
// Behind Render's proxy, real client IPs arrive via X-Forwarded-For.
// Opt in with TRUST_PROXY=1 in production so rate-limit buckets key on
// real clients instead of the shared proxy address.
if (process.env.TRUST_PROXY) app.set("trust proxy", 1);

app.use(corsMiddleware);
app.use(rateLimitMiddleware);
app.use(express.json({ limit: "2mb" }));

// JSON body parse errors -> 400 invalid-argument (callable envelope).
app.use((err, req, res, next) => {
  if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) {
    return res.status(400).json({
      error: { status: "INVALID_ARGUMENT", message: "Malformed JSON body." },
    });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({
      error: { status: "PAYLOAD_TOO_LARGE", message: "Request body too large." },
    });
  }
  return next(err);
});

async function healthRoute(req, res) {
  try {
    const health = await healthCheck();
    return res.status(health.status === "ok" ? 200 : 503).json(health);
  } catch (err) {
    console.error(err);
    return res.status(503).json({
      status: "degraded",
      timestamp: new Date().toISOString(),
      checks: { firestore: "unreachable" },
    });
  }
}

app.get("/health", healthRoute);
app.get("/", healthRoute);

// Callable-style dispatch.
app.all("/call/:name", (req, res) => {
  if (req.method !== "POST") {
    return methodNotAllowed(req, res);
  }
  return dispatch(req, res, req.params.name);
});
app.all("/call", (req, res) => {
  if (req.method !== "POST") {
    return methodNotAllowed(req, res);
  }
  return res.status(404).json({
    error: { status: "NOT_FOUND", message: "Function not found." },
  });
});

// Emulator-style path: POST /:projectId/:region/:name (params ignored).
app.post("/:projectId/:region/:name", (req, res) => {
  return dispatch(req, res, req.params.name);
});

// Anything else is an unknown endpoint (callable-style 404 envelope).
app.use((req, res) => {
  return res.status(404).json({
    error: { status: "NOT_FOUND", message: "Function not found." },
  });
});

// Final error handler (e.g. unexpected errors from middleware).
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return;
  return sendError(res, err);
});

const PORT = Number(process.env.PORT) || 8081;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`ITI Attendance backend listening on port ${PORT}`);
  });
}

module.exports = app;
module.exports.app = app;
module.exports.createContext = createContext;
module.exports.dispatch = dispatch;
