/**
 * Cloudflare Workers entry point for the HaloPSA MCP Server.
 *
 * Serves the full MCP server over the Streamable HTTP transport using the SDK's
 * Web Standard transport (Request/Response), which runs natively on Workers.
 * It reuses the exact same `createMcpServer()` factory as the stdio / Node HTTP
 * entrypoints (see `mcp-server.ts`), so there is no second tool implementation
 * to maintain.
 *
 * Every /mcp request except OPTIONS requires X-Gateway-S2S signed with
 * CONDUIT_S2S_SECRET, regardless of AUTH_MODE. For local development only,
 * MCP_ALLOW_INSECURE_DEV=1 permits an empty secret. Short secrets and known
 * placeholders are always rejected.
 *
 * HaloPSA credentials are bound per request via AsyncLocalStorage (`runWithCredentials`),
 * resolved in order:
 * 1. Gateway headers (when AUTH_MODE=gateway):
 *    - X-Halo-Client-ID
 *    - X-Halo-Client-Secret
 *    - X-Halo-Tenant (optional if base URL given)
 *    - X-Halo-Base-URL (optional if tenant given)
 * 2. Worker secrets / vars (env mode):
 *    - HALOPSA_CLIENT_ID
 *    - HALOPSA_CLIENT_SECRET
 *    - HALOPSA_TENANT / HALOPSA_BASE_URL
 *
 * In env mode, `tools/list` and `initialize` work without HaloPSA credentials.
 *
 * The HaloPSA SDK (`@wyre-ai/node-halopsa`) uses the global `fetch`
 * API, so it runs natively on the Workers runtime with `nodejs_compat`
 * (needed for AsyncLocalStorage).
 */

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  createMcpServer,
  resolveGatewayCredentials,
  buildCredentials,
  type HaloPsaCredentials,
} from "./mcp-server.js";
import { runWithCredentials } from "./utils/client.js";
import { runWithServerRef } from "./utils/server-ref.js";
import { verifyS2sHeader, S2S_HEADER } from "./s2s-verify.js";
import { CHANGE_RECEIPTS_HEADER, runWithChangeReceipts } from "./utils/receipt-context.js";

export interface Env {
  HALOPSA_CLIENT_ID?: string;
  HALOPSA_CLIENT_SECRET?: string;
  HALOPSA_TENANT?: string;
  HALOPSA_BASE_URL?: string;
  AUTH_MODE?: string;
  LOG_LEVEL?: string;
  CONDUIT_S2S_SECRET?: string;
  MCP_ALLOW_INSECURE_DEV?: string;
  CORS_ALLOWED_ORIGINS?: string;
  CHANGE_RECEIPTS?: string;
}

// Match the Node HTTP entry in index.ts.
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-real-secret",
  "your-s2s-secret",
  "your-secret",
  "changeme",
  "change-me",
  "placeholder",
  "secret",
  "example",
  "replace-me",
  "s2s-secret",
]);

const MIN_S2S_SECRET_LENGTH = 32;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, X-Halo-Client-ID, X-Halo-Client-Secret, X-Halo-Tenant, X-Halo-Base-URL, X-Gateway-S2S, X-Conduit-Change-Receipts",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withCors(res: Response, request: Request, env: Env): Response {
  const headers = new Headers(res.headers);
  headers.delete("Access-Control-Allow-Origin");
  const allowedOrigins = env.CORS_ALLOWED_ORIGINS;
  if (allowedOrigins && !headers.get("Vary")?.split(",").some((v) => v.trim().toLowerCase() === "origin")) {
    headers.append("Vary", "Origin");
  }
  const origin = request.headers.get("Origin");
  if (
    origin &&
    origin !== "*" &&
    allowedOrigins?.split(",").some((entry) => entry.trim() === origin)
  ) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * Run the MCP request through a fresh server + transport (stateless).
 * Credentials, when available, are bound to the async context so the
 * lazily-created HaloPSA client picks them up per request. The server is
 * likewise bound to the per-request async context (not a module-level
 * global) so elicitation helpers resolve *this* request's server even
 * after await gaps, and never a concurrent request's — see
 * utils/server-ref.ts.
 */
async function handleMcp(request: Request): Promise<Response> {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  return runWithServerRef(server, async () => {
    await server.connect(transport);

    try {
      return await transport.handleRequest(request);
    } finally {
      await transport.close();
      await server.close();
    }
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // CORS preflight
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  if (url.pathname === "/health" || url.pathname === "/healthz") {
    return json({ status: "ok" });
  }

  if (url.pathname === "/mcp") {
    const secret = env.CONDUIT_S2S_SECRET?.trim() ?? "";
    if (!secret && env.MCP_ALLOW_INSECURE_DEV !== "1") {
      return json({ error: "CONDUIT_S2S_SECRET is not configured." }, 503);
    }
    if (
      secret &&
      (KNOWN_PLACEHOLDER_SECRETS.has(secret.toLowerCase()) || secret.length < MIN_S2S_SECRET_LENGTH)
    ) {
      return json(
        { error: `CONDUIT_S2S_SECRET must be a non-placeholder secret of at least ${MIN_S2S_SECRET_LENGTH} characters.` },
        503
      );
    }

    const s2sVerified = verifyS2sHeader(request.headers.get(S2S_HEADER) ?? undefined, secret);
    if (secret && !s2sVerified) {
      return json({
        error: "Missing or invalid X-Gateway-S2S header: this endpoint only accepts requests signed by the gateway.",
      }, 401);
    }

    const authMode = env.AUTH_MODE || "env";
    if (authMode !== "env" && authMode !== "gateway") {
      return json({ error: 'Invalid AUTH_MODE: expected "env" or "gateway".' }, 400);
    }

    let creds: HaloPsaCredentials | undefined;
    if (authMode === "gateway") {
      const resolved = resolveGatewayCredentials(
        (name) => request.headers.get(name) ?? undefined
      );
      if (resolved.error) {
        return json(
          {
            error: "Missing credentials",
            message: resolved.error,
            required: ["X-Halo-Client-ID", "X-Halo-Client-Secret"],
            optional: ["X-Halo-Tenant", "X-Halo-Base-URL"],
          },
          401
        );
      }
      creds = resolved.creds;
    } else {
      // env mode: build credentials from Worker secrets if present.
      // (Absent creds are fine — tools/list still works, tools/call errors.)
      const resolved = buildCredentials(
        env.HALOPSA_CLIENT_ID,
        env.HALOPSA_CLIENT_SECRET,
        env.HALOPSA_TENANT,
        env.HALOPSA_BASE_URL
      );
      creds = resolved.creds;
    }

    return runWithChangeReceipts(
      env.CHANGE_RECEIPTS,
      s2sVerified,
      request.headers.get(CHANGE_RECEIPTS_HEADER) ?? undefined,
      () => creds
        ? runWithCredentials(creds, () => handleMcp(request))
        : handleMcp(request)
    );
  }

  return json({ error: "Not found", endpoints: ["/mcp", "/health"] }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return withCors(await route(request, env), request, env);
  },
};
