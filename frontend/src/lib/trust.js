// Client for the Anvi Trust API (trust-api.anviinnovate.com). Used by the quote form (POST /quote).
const BASE = import.meta.env.PUBLIC_TRUST_API || "https://trust-api.anviinnovate.com";

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message || data?.error || `Request failed (${status})`);
    this.status = status;
    this.code = data?.error;
    this.data = data;
  }
}

export async function trust(path, { method = "GET", body, signal } = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method, credentials: "include", signal,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { message: "Network error — check your connection and try again." });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
