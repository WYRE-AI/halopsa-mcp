import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeReceiptsEnabled } from "../utils/receipt-context.js";
import { RECEIPT_META_KEY } from "../utils/receipt.js";
import worker, { type Env } from "../worker.js";

vi.mock("../utils/client.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../utils/client.js")>(),
  getClient: async () => ({ actions: { create: async () => ({ id: 9 }) } }),
}));

const secret = "test-gateway-secret";

interface WorkerResponseBody {
  result?: {
    content: unknown;
    _meta?: Record<string, unknown>;
  };
}

async function callWorker(env: Env, receiptHeader?: string, signature?: string) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  });
  if (receiptHeader !== undefined) headers.set("X-Conduit-Change-Receipts", receiptHeader);
  if (signature !== undefined) headers.set("X-Gateway-S2S", signature);
  const response = await worker.fetch(new Request("http://worker.local/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "halopsa_tickets_add_action", arguments: { ticket_id: 42, note: "Example" } },
    }),
  }), env);
  return { status: response.status, body: (await response.json()) as WorkerResponseBody };
}

describe("change receipt gating", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("requires verified S2S and an exact opt-in header in header mode", async () => {
    const timestamp = `t=${Math.floor(Date.now() / 1000)}`;
    const signature = `${timestamp},v1=${createHmac("sha256", secret).update(timestamp).digest("hex")}`;
    const mode = { CHANGE_RECEIPTS: "header" };
    const signedEnv = { ...mode, CONDUIT_S2S_SECRET: secret };

    const [unverified, signed, wrongOptIn, invalid, unsigned] = await Promise.all([
      callWorker(mode, "1", signature),
      callWorker(signedEnv, "1", signature),
      callWorker(signedEnv, "01", signature),
      callWorker(signedEnv, "1", "invalid"),
      callWorker(signedEnv, "1"),
    ]);
    expect(unverified.body.result?.content).toBeDefined();
    expect(unverified.body.result?._meta).toBeUndefined();
    expect(signed.body.result?._meta?.[RECEIPT_META_KEY]).toMatchObject({
      operation: "action", entity: { id: 9 },
    });
    expect(wrongOptIn.body.result?.content).toBeDefined();
    expect(wrongOptIn.body.result?._meta).toBeUndefined();
    for (const response of [invalid, unsigned]) {
      expect(response.status).toBe(200);
      expect(response.body.result?.content).toBeDefined();
      expect(response.body.result?._meta).toBeUndefined();
    }
  });

  it("emits in on mode and defaults to off", async () => {
    const enabled = await callWorker({ CHANGE_RECEIPTS: "on" });
    expect(enabled.body.result?._meta?.[RECEIPT_META_KEY]).toBeDefined();
    for (const mode of [undefined, "off"]) {
      const disabled = await callWorker({ CHANGE_RECEIPTS: mode }, "1");
      expect(disabled.body.result?.content).toBeDefined();
      expect(disabled.body.result?._meta).toBeUndefined();
    }
  });

  it("uses the env in stdio and warns only once for an invalid mode", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [mode, enabled] of [
      [undefined, false], ["off", false], ["header", false], ["on", true],
      ["invalid", false], ["invalid", false],
    ] as const) {
      vi.stubEnv("CHANGE_RECEIPTS", mode);
      expect(changeReceiptsEnabled()).toBe(enabled);
    }
    expect(warn).toHaveBeenCalledOnce();
  });
});
