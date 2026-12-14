import { beforeEach, describe, expect, it, vi } from "vitest";
import { ticketsHandler } from "../../domains/tickets.js";
import { runWithChangeReceipts } from "../../utils/receipt-context.js";
import { RECEIPT_META_KEY, safeErrorDetail } from "../../utils/receipt.js";

const client = vi.hoisted(() => ({
  tickets: { get: vi.fn(), update: vi.fn() },
  actions: { create: vi.fn() },
}));

vi.mock("../../utils/client.js", () => ({
  getClient: async () => client,
}));

const update = "halopsa_tickets_update";
const addAction = "halopsa_tickets_add_action";
const call = (tool: string, args: Record<string, unknown>, mode = "on") =>
  runWithChangeReceipts(mode, false, undefined, () =>
    ticketsHandler.handleCall(tool, { ticket_id: 42, ...args })
  );

describe("ticket change receipts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    client.tickets.get.mockResolvedValue({ summary: "Before value", status_id: 1, agent_id: 3 });
  });

  it("emits only changed field names and keeps response content unchanged", async () => {
    const ticket = { id: 42, summary: "After value", status_id: 2, agent_id: 4, priority_id: 8 };
    client.tickets.update.mockResolvedValue(ticket);
    const result = await call(update, { summary: ticket.summary, status_id: 2, agent_id: 4 });
    expect(client.tickets.get).toHaveBeenCalledWith(42);
    expect(client.tickets.get.mock.invocationCallOrder[0]).toBeLessThan(
      client.tickets.update.mock.invocationCallOrder[0]
    );
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(ticket, null, 2) }]);
    const receipt = result._meta?.[RECEIPT_META_KEY];
    expect(receipt).toEqual({
      version: 1,
      receiptId: expect.any(String),
      vendor: "halopsa",
      tool: update,
      at: expect.any(String),
      operation: "update",
      entity: { type: "Ticket", id: 42 },
      changedFields: ["agent_id", "status_id", "summary"],
      reversible: false,
      reason: "revert_tool_pending",
      warnings: ["status_change_may_notify", "assignment_change_may_notify"],
      undo: null,
      undoDigest: null,
    });
    expect(JSON.stringify(receipt)).not.toMatch(/Before value|After value/);
  });

  it("logs sanitized before-state failures to stderr and completes the update", async () => {
    const secret = "fake-ticket-token";
    const url = "https://example.invalid/tickets/42";
    const message = `Request failed for ${url} using ${secret}`;
    client.tickets.get.mockRejectedValue(Object.assign(new TypeError(message), { status: 403 }));
    client.tickets.update.mockResolvedValue({ id: 42 });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const result = await call(update, { summary: "New value", details: undefined });
      expect(client.tickets.update).toHaveBeenCalledOnce();
      expect(result._meta?.[RECEIPT_META_KEY]).toMatchObject({
        changedFields: ["summary"], reversible: false, reason: "before_state_unavailable",
      });
      expect(error).toHaveBeenCalledExactlyOnceWith(
        "Could not read ticket before update for change receipt. TypeError (HTTP 403)"
      );
      const [line] = error.mock.calls[0];
      expect(line).not.toContain(message);
      expect(line).not.toContain(secret);
      expect(line).not.toContain(url);
      expect(log).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      log.mockRestore();
      debug.mockRestore();
    }
  });

  it("compares the update response with before state even when the sent value differs", async () => {
    client.tickets.update.mockResolvedValue({ id: 42, summary: "Before value" });
    const result = await call(update, { summary: "Attempted value" });
    expect(result._meta?.[RECEIPT_META_KEY]).toMatchObject({ changedFields: [], reason: "no_change" });
  });

  it("skips the before GET and receipt when disabled", async () => {
    client.tickets.update.mockResolvedValue({ id: 42 });
    expect((await call(update, { status_id: 2 }, "off"))._meta).toBeUndefined();
    expect(client.tickets.get).not.toHaveBeenCalled();
    expect(client.tickets.update).toHaveBeenCalledOnce();
  });

  it.each([
    { minutes: 15, id: 58, reason: "time_logged" },
    { minutes: 0, id: undefined, reason: "notification_may_have_sent" },
  ])("emits $reason for actions", async ({ minutes: minutes, id, reason }) => {
    client.actions.create.mockResolvedValue({ id });
    const result = await call(addAction, { note: "Action text", time_minutes: minutes, hidden_from_user: true });
    expect(client.actions.create).toHaveBeenCalledWith({
      ticket_id: 42, note: "Action text", timetaken: minutes / 60,
      hiddenfromuser: true, outcome: "Private Note",
    });
    expect(result._meta?.[RECEIPT_META_KEY]).toMatchObject({
      tool: addAction,
      operation: "action",
      entity: { type: "Action", id: id ?? null, parentType: "Ticket", parentId: 42 },
      changedFields: ["hiddenfromuser", "note", "outcome", "timetaken"],
      reversible: false,
      reason,
      undo: null,
      undoDigest: null,
    });
    expect(JSON.stringify(result._meta)).not.toContain("Action text");
    expect(client.tickets.get).not.toHaveBeenCalled();
  });

  it("omits metadata for an error result", async () => {
    const result = await call(addAction, { time_minutes: -1 });
    expect(result).toMatchObject({ isError: true });
    expect(result._meta).toBeUndefined();
    expect(client.actions.create).not.toHaveBeenCalled();
  });
});

describe("safeErrorDetail", () => {
  it.each([
    [Object.assign(new RangeError("private"), { statusCode: 429 }), "RangeError (HTTP 429)"],
    [{ status: "403", response: { status: 503, data: "private" } }, "object (HTTP 503)"],
    [{ status: "403", statusCode: "429", response: { status: "503" } }, "object"],
    ["private", "string"],
  ])("returns only the error name or type and a numeric status (%#)", (error, detail) => {
    expect(safeErrorDetail(error)).toBe(detail);
  });
});
