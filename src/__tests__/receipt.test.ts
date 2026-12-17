import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildReceipt, canonicalJson, undoDigest, valuesEqual } from "../utils/receipt.js";

const vector = { b: 1, a: [true, null, "x"], c: { z: "é", y: 2 } };
const canonicalVector = '{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":"é"}}';

function reversibleReceipt(args: Record<string, unknown>, changedFields = ["summary", "priority_id"]) {
  return buildReceipt({
    vendor: "halopsa",
    tool: "halopsa_tickets_update",
    operation: "update",
    entity: { type: "Ticket", id: 42 },
    changedFields,
    reversible: true,
    reason: null,
    undo: { tool: "halopsa_revert_ticket_update", args },
  });
}

describe("canonicalJson and undoDigest", () => {
  it("matches the contract vector and hashes the UTF-8 bytes", () => {
    expect(canonicalJson(vector)).toBe(canonicalVector);
    expect(undoDigest(vector)).toBe("sha256:cfa183f4b8373ff99b908f3e7d111cda8953de5035f9bf3d83b65d428ef0361c");
    expect(undoDigest(vector)).toBe(
      "sha256:" + createHash("sha256").update(canonicalVector, "utf8").digest("hex")
    );
  });

  it("sorts keys by UTF-16 code units and drops undefined object members", () => {
    expect(canonicalJson({ 2: 2, 10: 10, z: undefined, Z: 0 })).toBe('{"10":10,"2":2,"Z":0}');
  });

  it.each([undefined, () => {}, 1n, NaN, Infinity, [undefined], Array(1)].map((value) => ({ value })))(
    "rejects unsupported input %#",
    ({ value }) => expect(() => canonicalJson(value)).toThrow(TypeError)
  );
});

describe("buildReceipt", () => {
  it("binds the digest to the serialized undo args and sorts field names", () => {
    const receipt = reversibleReceipt({ restore: { summary: "before", missing: undefined } });
    expect(receipt).toMatchObject({
      version: 1,
      reversible: true,
      reason: null,
      changedFields: ["priority_id", "summary"],
      undo: { args: { restore: { summary: "before" } } },
    });
    expect(receipt.undoDigest).toBe(undoDigest(receipt.undo?.args));
    expect(receipt.receiptId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Date(receipt.at).toISOString()).toBe(receipt.at);

    expect(buildReceipt({ ...receipt, reversible: false, reason: "no_change", undo: null }))
      .toMatchObject({ reversible: false, reason: "no_change", undo: null, undoDigest: null });
  });

  it("applies the string and UTF-8 byte caps", () => {
    expect(reversibleReceipt({ restore: { summary: "!".repeat(1024) } }).reversible).toBe(true);
    const oversizedArgs = { expect: Array.from({ length: 9 }, () => "é".repeat(1024)) };
    expect(canonicalJson(oversizedArgs).length).toBeLessThan(16384);
    for (const args of [{ restore: { summary: "!".repeat(1025) } }, oversizedArgs]) {
      expect(reversibleReceipt(args)).toMatchObject({
        reversible: false, reason: "too_large", undo: null, undoDigest: null,
      });
    }
  });

  it.each([
    "eyJabc.def.ghi",
    "sk-abcdefghijkl",
    "an embedded ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop== run",
    "4f".repeat(16),
  ])("drops undo with a secret-pattern value (%#)", (value) => {
    const receipt = reversibleReceipt({ expect: { summary: [value] } });
    expect(receipt).toMatchObject({
      reversible: false, reason: "redacted_field", undo: null, undoDigest: null,
    });
    expect(JSON.stringify(receipt)).not.toContain(value);
  });

  it("rejects sensitive field names and permits emails", () => {
    expect(reversibleReceipt({ restore: { summary: "user@example.com" } }).reversible).toBe(true);
    expect(reversibleReceipt({ restore: { API_KEY: "hidden" } }).reason).toBe("redacted_field");
    expect(reversibleReceipt({}, ["password"]).reason).toBe("redacted_field");
  });
});

describe("valuesEqual", () => {
  it("normalizes dates on date-like fields", () => {
    const utc = "2026-07-01T12:00:00Z";
    const offset = "2026-07-01T08:00:00-04:00";
    expect(valuesEqual("dateoccurred", utc, offset)).toBe(true);
    expect(valuesEqual("updated_at", utc, offset)).toBe(true);
    expect(valuesEqual("summary", utc, offset)).toBe(false);
    expect(valuesEqual("dateoccurred", "invalid", "also invalid")).toBe(false);
  });

  it("compares canonical JSON and distinguishes missing and null values", () => {
    expect(valuesEqual("example", { a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(valuesEqual("example", [1, 2], [2, 1])).toBe(false);
    expect(valuesEqual("example", undefined, null)).toBe(false);
  });
});
