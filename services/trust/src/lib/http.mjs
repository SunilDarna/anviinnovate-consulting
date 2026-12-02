// HTTP helpers for API Gateway HTTP API (payload v2): CORS, JSON responses,
// cookie parsing, body parsing and a tiny method/path router.

const ORIGINS = (process.env.ALLOWED_ORIGINS || "https://anviinnovate.com,https://www.anviinnovate.com")
  .split(",").map((s) => s.trim()).filter(Boolean);

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const bad = (code, message, details) => new HttpError(400, code, message, details);
export const forbidden = (message = "forbidden") => new HttpError(403, "forbidden", message);
export const notFound = (message = "not found") => new HttpError(404, "not_found", message);
export const conflict = (code, message) => new HttpError(409, code, message);
export const tooMany = (message = "too many requests") => new HttpError(429, "rate_limited", message);
export const unavailable = (code, message) => new HttpError(503, code, message);

function cors(event) {
  const origin = event?.headers?.origin || "";
  const allow = ORIGINS.includes(origin) ? origin : ORIGINS[0];
  return {
    "access-control-allow-origin": allow,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    vary: "Origin",
  };
}

export function respond(event, status, body, headers = {}) {
  return {
    statusCode: status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...cors(event),
      ...headers,
    },
    body: body === undefined ? "" : JSON.stringify(body),
  };
}

export function getCookie(event, name) {
  for (const c of event?.cookies || []) {
    const i = c.indexOf("=");
    if (i > 0 && c.slice(0, i).trim() === name) return decodeURIComponent(c.slice(i + 1));
  }
  const header = event?.headers?.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function readBody(event, { maxBytes = 2_000_000 } = {}) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  if (Buffer.byteLength(raw) > maxBytes) throw new HttpError(413, "payload_too_large", `body exceeds ${maxBytes} bytes`);
  try {
    return JSON.parse(raw);
  } catch {
    throw bad("invalid_json", "request body must be JSON");
  }
}

export function rawBody(event) {
  if (!event.body) return "";
  return event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
}

export const clientIp = (event) => event?.requestContext?.http?.sourceIp || "0.0.0.0";

/**
 * Minimal router. Routes: [["GET", "/orgs/:orgId/vendors", handler], ...]
 * Handler receives (ctx) with { event, params, query, body() }.
 */
export function router(routes) {
  const compiled = routes.map(([method, pattern, fn]) => {
    const keys = [];
    const re = new RegExp("^" + pattern.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return "([^/]+)"; }) + "/?$");
    return { method, re, keys, fn };
  });
  return async (event, extra = {}) => {
    const method = event.requestContext?.http?.method || "GET";
    const path = event.rawPath || "/";
    if (method === "OPTIONS") return respond(event, 204);
    for (const r of compiled) {
      if (r.method !== method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const ctx = { event, params, query: event.queryStringParameters || {}, body: () => readBody(event), ...extra };
      return r.fn(ctx);
    }
    throw notFound("route not found");
  };
}

/** Wrap a handler: converts HttpError to JSON, logs unexpected errors without PII. */
export function handle(fn) {
  return async (event, context) => {
    try {
      const out = await fn(event, context);
      if (out && typeof out === "object" && "statusCode" in out) return out;
      return respond(event, 200, out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) {
        return respond(event, e.status, { ok: false, error: e.code, message: e.message, details: e.details });
      }
      console.error(JSON.stringify({ level: "error", msg: "unhandled", path: event?.rawPath, err: e?.message, stack: e?.stack?.split("\n").slice(0, 4) }));
      return respond(event, 500, { ok: false, error: "server_error", message: "Something went wrong. Please try again." });
    }
  };
}
