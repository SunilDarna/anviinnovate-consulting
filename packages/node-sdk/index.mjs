/**
 * Official Node.js SDK for Anvi Innovate AegisGate.
 */
export class AegisGateClient {
  constructor({ apiKey, baseUrl = "https://gateway.anviinnovate.com", userRoles = ["public"] }) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.userRoles = userRoles;
  }

  _headers() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "X-Aegis-User-Roles": this.userRoles.join(","),
      "Content-Type": "application/json",
    };
  }

  async chat({ messages, model = "gpt-4o", sessionId = "default", ragChunks } = {}) {
    const body = { model, session_id: sessionId, messages };
    if (ragChunks) body.rag_chunks = ragChunks;
    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: this._headers(),
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
    return data;
  }

  async verifyTool({ orgId, toolName, args = {}, schema } = {}) {
    const res = await fetch(`${this.baseUrl}/v1/tools/verify`, {
      method: "POST",
      headers: this._headers(),
      body: JSON.stringify({ org_id: orgId, tool_name: toolName, args, schema }),
    });
    return res.json();
  }
}
