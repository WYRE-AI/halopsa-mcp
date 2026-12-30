import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as mcpServer from "../mcp-server.js";
import * as receipts from "../utils/receipt-context.js";
import worker, { type Env } from "../worker.js";

const secret = "0123456789abcdef0123456789abcdef";
const configured = { CONDUIT_S2S_SECRET: secret };
const origin = "https://console.example.org";
const allowOrigin = "Access-Control-Allow-Origin";

function sign(key = secret, seconds = Math.floor(Date.now() / 1000)) {
  const timestamp = `t=${seconds}`;
  const hmac = createHmac("sha256", key).update(timestamp).digest("hex");
  return `${timestamp},v1=${hmac}`;
}

function post(env: Env, signature?: string, requestOrigin = origin, extraHeaders: Record<string, string> = {}) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    Origin: requestOrigin,
    ...extraHeaders,
  });
  if (signature) headers.set("X-Gateway-S2S", signature);
  return worker.fetch(new Request("http://worker.local/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  }), env);
}

describe("Worker gateway verification", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("refuses an unconfigured request before creating the MCP server", async () => {
    const create = vi.spyOn(mcpServer, "createMcpServer");
    const res = await post({});
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("CONDUIT_S2S_SECRET") });
    expect(create).not.toHaveBeenCalled();
  });

  it("serves local development requests with no secret", async () => {
    const res = await post({ MCP_ALLOW_INSECURE_DEV: "1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: 1, result: {} });
  });

  it("passes only verified signatures to change receipts", async () => {
    const run = vi.spyOn(receipts, "runWithChangeReceipts");
    await post({ MCP_ALLOW_INSECURE_DEV: "1" });
    await post(configured, sign());
    expect(run.mock.calls.map(([, verified]) => verified)).toEqual([false, true]);
  });

  it.each(["ChangeMe", "a".repeat(31)])("refuses %s even in development", async (value) => {
    const res = await post({ CONDUIT_S2S_SECRET: value, MCP_ALLOW_INSECURE_DEV: "1" }, sign(value));
    expect(res.status).toBe(503);
  });

  it("refuses a signed request with a 31-character secret", async () => {
    const short = secret.slice(0, 31);
    expect((await post({ CONDUIT_S2S_SECRET: short }, sign(short))).status).toBe(503);
  });

  it.each([undefined, "", "env", "gateway"])(
    "serves a signed request with a 32-character secret in mode %j",
    async (mode) => {
      const headers = mode === "gateway" ? {
        "X-Halo-Client-ID": "client",
        "X-Halo-Client-Secret": "client-secret",
        "X-Halo-Tenant": "test",
      } : undefined;
      const res = await post({ ...configured, AUTH_MODE: mode }, sign(), origin, headers);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: 1, result: {} });
    }
  );

  it("rejects an unknown AUTH_MODE only after S2S verification", async () => {
    const env = { ...configured, AUTH_MODE: "gatewy" };
    expect((await post({ AUTH_MODE: env.AUTH_MODE })).status).toBe(503);
    expect((await post(env)).status).toBe(401);
    const res = await post(env, sign());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid AUTH_MODE: expected "env" or "gateway".' });
  });

  it.each([undefined, "env", "gateway"])("checks S2S before credentials in mode %s", async (mode) => {
    const res = await post({ ...configured, AUTH_MODE: mode, MCP_ALLOW_INSECURE_DEV: "1" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "Missing or invalid X-Gateway-S2S header: this endpoint only accepts requests signed by the gateway.",
    });
  });

  it("rejects wrong and expired signatures", async () => {
    expect((await post(configured, sign("x".repeat(32)))).status).toBe(401);
    expect((await post(configured, sign(secret, Math.floor(Date.now() / 1000) - 301))).status).toBe(401);
  });

  it("verifies the signature with the trimmed secret", async () => {
    const res = await post({ CONDUIT_S2S_SECRET: `  ${secret}  ` }, sign());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: 1, result: {} });
  });
});

describe("Worker CORS", () => {
  it.each([undefined, `https://other.example.org, ${origin} `])(
    "applies the origin policy across routes with allowlist %s",
    async (CORS_ALLOWED_ORIGINS) => {
      const env = { CORS_ALLOWED_ORIGINS };
      const request = (path: string, method = "GET") => worker.fetch(
        new Request(`http://worker.local${path}`, { method, headers: { Origin: origin } }),
        env
      );
      const responses = [
        await request("/health"),
        await request("/healthz"),
        await request("/mcp", "OPTIONS"),
        await post({ ...env, ...configured }, sign()),
        await post({ ...env, ...configured }),
        await post(env),
        await request("/unknown"),
      ];
      expect(responses.map((res) => res.status)).toEqual([200, 200, 204, 200, 401, 503, 404]);
      for (const res of responses) {
        expect(res.headers.get(allowOrigin)).toBe(CORS_ALLOWED_ORIGINS ? origin : null);
        if (CORS_ALLOWED_ORIGINS) expect(res.headers.get("Vary")).toBe("Origin");
      }
    }
  );

  it("varies by Origin even without an Origin header", async () => {
    const res = await worker.fetch(new Request("http://worker.local/health"), {
      CORS_ALLOWED_ORIGINS: origin,
    });
    expect(res.headers.get(allowOrigin)).toBeNull();
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it.each(["*", origin + ".other.org"])("does not echo %s", async (value) => {
    const res = await post({ CORS_ALLOWED_ORIGINS: `*,${origin}` }, undefined, value);
    expect(res.headers.get(allowOrigin)).toBeNull();
    expect(res.headers.get("Vary")).toBe("Origin");
  });
});
