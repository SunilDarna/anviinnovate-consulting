/**
 * AegisShield Edge Gate — Cloudflare Worker
 * Sits between Internet/Attacker AI Bots and Client Business Origin.
 * Logs -> Notifies (trust-api.anviinnovate.com) -> Prevents (403 / 429 + Security Headers).
 */

const EXPLOIT_PATH_RE = /(\/\.env|\/\.git|\/wp-login\.php|\/xmlrpc\.php|\/phpmyadmin|\/actuator\/env|\.\.\/|%2e%2e|<script|union\s+select|169\.254\.169\.254)/i;
const BAD_BOT_UA_RE = /(sqlmap|nikto|nuclei|masscan|zgrab|dirbuster|gobuster|wpscan|acunetix|scrapy|headlesschrome)/i;

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const ua = request.headers.get("user-agent") || "";
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const target = `${url.pathname}${url.search}`;

    // 1. Deterministic Exploit & AI-Scanner Probe Block
    if (EXPLOIT_PATH_RE.test(target) || BAD_BOT_UA_RE.test(ua)) {
      ctx.waitUntil(emitTelemetry(env, {
        severity: "high",
        kind: "edge_exploit_blocked",
        ip,
        ua,
        path: url.pathname,
        method: request.method,
      }));
      return new Response(JSON.stringify({
        blocked: true,
        gate: "AegisShield Edge",
        reason: EXPLOIT_PATH_RE.test(target) ? "EXPLOIT_PROBE_BLOCKED" : "AUTOMATED_SCANNER_BLOCKED",
      }), {
        status: 403,
        headers: { "content-type": "application/json", ...SECURITY_HEADERS },
      });
    }

    // 2. Sliding-Window Rate Limit via Cloudflare Rate Limiter binding (if configured)
    if (env.RATE_LIMITER) {
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) {
        ctx.waitUntil(emitTelemetry(env, { severity: "warning", kind: "edge_rate_limited", ip, path: url.pathname }));
        return new Response(JSON.stringify({ blocked: true, reason: "RATE_LIMIT_EXCEEDED" }), {
          status: 429,
          headers: { "content-type": "application/json", "Retry-After": "60", ...SECURITY_HEADERS },
        });
      }
    }

    // 3. Forward to Origin and inject hardened Security Headers
    const originResp = await fetch(request);
    const resp = new Response(originResp.body, originResp);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!resp.headers.has(k)) resp.headers.set(k, v);
    }
    return resp;
  },
};

async function emitTelemetry(env, event) {
  if (!env.AEGIS_TELEMETRY_URL || !env.AEGIS_API_KEY) return;
  try {
    await fetch(env.AEGIS_TELEMETRY_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-aegis-key": env.AEGIS_API_KEY,
      },
      body: JSON.stringify({ ...event, at: new Date().toISOString() }),
    });
  } catch {
    // Telemetry is best-effort; never break edge response
  }
}
