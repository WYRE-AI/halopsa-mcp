import { createHash, randomUUID } from "node:crypto";

export const RECEIPT_META_KEY = "ai.wyre/receipt";

export function safeErrorDetail(err: unknown): string {
  let name: string = typeof err;
  try {
    if (err instanceof Error) {
      const errorName = err.name;
      name = typeof errorName === "string" && /^[A-Za-z_$][\w$]*$/.test(errorName)
        ? errorName
        : "Error";
    }
    if (err !== null && (typeof err === "object" || typeof err === "function")) {
      const error = err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
      const status = [error.status, error.statusCode, error.response?.status]
        .find((value) => typeof value === "number" && Number.isFinite(value));
      if (typeof status === "number") return `${name} (HTTP ${status})`;
    }
  } catch {
    // Error properties can have throwing getters.
  }
  return name;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + Array.from(value, canonicalJson).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record).sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key]));
    return "{" + entries.join(",") + "}";
  }
  throw new TypeError("Unsupported canonical JSON value");
}

function digestCanonicalJson(json: string): string {
  return "sha256:" + createHash("sha256").update(json, "utf8").digest("hex");
}

export function undoDigest(args: unknown): string {
  return digestCanonicalJson(canonicalJson(args));
}

const SECRET_FIELD =
  /(?:password|secret|token|api[_-]?key|authorization|credential|client[_-]?secret|private[_-]?key|passphrase|cookie|session)/i;
const SECRET_VALUES = [
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/,
  /(?:sk-|pk_|ghp_|gho_|xox[baprs]-)[\w-]{12,}/,
  /(?<![\w+/-])(?=[\w+/-]*[A-Za-z0-9])[\w+/-]{40,}={0,2}(?![\w+/-])/,
  /\b[A-Fa-f0-9]{32,}\b/,
];

function undoValueIssue(value: unknown): "redacted_field" | "too_large" | null {
  if (typeof value === "string") {
    if (value.length > 1024) return "too_large";
    if (SECRET_VALUES.some((pattern) => pattern.test(value))) return "redacted_field";
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      if (SECRET_FIELD.test(key)) return "redacted_field";
      const issue = undoValueIssue(child);
      if (issue) return issue;
    }
  }
  return null;
}

interface ReceiptDetails {
  vendor: "autotask" | "halopsa";
  tool: string;
  operation: "create" | "update" | "delete" | "action";
  entity: { type: string; id: number | null; parentType?: string; parentId?: number };
  changedFields: readonly string[];
  warnings?: readonly string[];
}

type Undo = { tool: string; args: Record<string, unknown> };
type ReceiptInput = ReceiptDetails & (
  | { reversible: true; reason: null; undo: Undo }
  | { reversible: false; reason: string; undo: null }
);

export function buildReceipt(input: ReceiptInput) {
  const { vendor, tool, operation, entity, changedFields, warnings = [] } = input;
  const { type, id, parentType, parentId } = entity;
  let undo: Undo | null = null;
  let digest: string | null = null;
  let reason = input.reason;

  if (input.reversible) {
    if (!input.undo) throw new TypeError("Reversible receipt requires undo");
    const args = input.undo.args;
    reason = changedFields.some((field) => SECRET_FIELD.test(field))
      ? "redacted_field"
      : undoValueIssue(args);
    if (reason === null) {
      const json = canonicalJson(args);
      if (new TextEncoder().encode(json).length > 16384) {
        reason = "too_large";
      } else {
        undo = { tool: input.undo.tool, args: JSON.parse(json) };
        digest = digestCanonicalJson(json);
      }
    }
  } else if (reason == null) {
    throw new TypeError("Irreversible receipt requires a reason");
  }

  return {
    version: 1 as const,
    receiptId: randomUUID(),
    vendor,
    tool,
    at: new Date().toISOString(),
    operation,
    entity: {
      type,
      id,
      ...(parentType === undefined ? {} : { parentType }),
      ...(parentId === undefined ? {} : { parentId }),
    },
    changedFields: [...new Set(changedFields)].sort(),
    reversible: undo !== null,
    reason,
    warnings: [...warnings],
    undo,
    undoDigest: digest,
  };
}

const DATE_LIKE_FIELD =
  /(?:^|_)(?:date|datetime|time|timestamp)(?:_|$)|_at$|(?:Date|Time|Timestamp|At)$|^date(?:occurred|created|lastupdate)$|^(?:deadline|response|resolution|closed|action)date$/;

export function valuesEqual(field: string, before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (before === undefined || after === undefined) return false;
  if (DATE_LIKE_FIELD.test(field) &&
      typeof before === "string" && typeof after === "string") {
    const beforeDate = Date.parse(before);
    const afterDate = Date.parse(after);
    if (Number.isFinite(beforeDate) && Number.isFinite(afterDate)) {
      return beforeDate === afterDate;
    }
  }
  return canonicalJson(before) === canonicalJson(after);
}
