import { afterEach, describe, expect, it, vi } from "vitest";
import { clearClient, getClient, runWithCredentials } from "../utils/client.js";

describe("SDK OAuth scope defaults", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearClient();
  });

  it.each([
    [400, "invalid_scope"],
    [401, "invalid_scope"],
    [400, "invalid_client"],
  ] as const)("handles HTTP %i %s", async (status, error) => {
    const scopes: (string | null)[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toContain("/auth/token");
      scopes.push(new URLSearchParams(String(init.body)).get("scope"));
      return Response.json({ error }, { status });
    });

    const client = await runWithCredentials(
      { clientId: "test-id", clientSecret: "test-secret", tenant: "test" },
      getClient
    );
    await expect(client.clients.list()).rejects.toThrow(/Failed to acquire token/);

    // SDK 1.1.3 introduced getGrantedScope alongside the new default and retry.
    if ("getGrantedScope" in client) {
      expect(scopes).toEqual(
        error === "invalid_scope" ? ["all:standard", "all"] : ["all:standard"]
      );
    } else {
      expect(scopes).toEqual(["all"]);
    }
  });
});
