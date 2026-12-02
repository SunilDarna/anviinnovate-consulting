// Client for the Anvi Trust API (trust-api.anviinnovate.com). Sends the session cookie.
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

export const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export const when = (s) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

export function readFileText(file, maxBytes = 1_500_000) {
  return new Promise((resolve, reject) => {
    if (file.size > maxBytes) return reject(new Error("File is too large (max 1.5 MB). Split it into parts."));
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Could not read the file."));
    r.readAsText(file);
  });
}

let rzpPromise;
export function loadRazorpay() {
  rzpPromise ||= new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve(window.Razorpay);
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve(window.Razorpay);
    s.onerror = () => reject(new Error("Could not load the payment window."));
    document.head.appendChild(s);
  });
  return rzpPromise;
}
