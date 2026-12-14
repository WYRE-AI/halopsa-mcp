import type { StandaloneActionListParams, Ticket } from "@wyre-ai/node-halopsa";
/**
 * Tickets domain handler
 *
 * Provides tools for ticket operations in HaloPSA.
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { DomainHandler, CallToolResult } from "../utils/types.js";
import { getClient } from "../utils/client.js";
import { changeReceiptsEnabled } from "../utils/receipt-context.js";
import { buildReceipt, RECEIPT_META_KEY, safeErrorDetail, valuesEqual } from "../utils/receipt.js";
import { elicitSelection } from "../utils/elicitation.js";
import { buildTicketCard, TICKET_CARD_META } from "../card.builder.js";
import { invalidInput } from "../utils/input-schema.js";
import {
  ticketCategorySchema,
  ticketListCategorySchema,
} from "../utils/category-input.js";

/**
 * Halo stores ticket categories as strings (the category name), not ids.
 * halopsa_categories_list returns those names with a level of 1–4.
 */
function haloCategoryProperty(level: 1 | 2 | 3 | 4) {
  return {
    type: "string" as const,
    description: `Halo category value (level ${level}). Use halopsa_categories_list to discover values.`,
  };
}

function ticketCategories(args: Record<string, unknown>) {
  return ticketCategorySchema.safeParse(args);
}

function ticketListCategories(args: Record<string, unknown>) {
  return ticketListCategorySchema.safeParse(args);
}

/** Convert MCP minutes to Halo's decimal hours without rounding. */
function actionTimeHours(
  args: Record<string, unknown>
): { hours?: number; error?: string } {
  for (const param of ["time_minutes", "timetaken"] as const) {
    const value = args[param];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    ) {
      return { error: `${param} must be a finite, non-negative number in minutes` };
    }
  }
  const minutes = args.time_minutes ?? args.timetaken;
  return { hours: minutes === undefined ? undefined : (minutes as number) / 60 };
}

/**
 * Get ticket domain tools
 */
function getTools(): Tool[] {
  return [
    {
      name: "halopsa_tickets_list",
      description:
        "List tickets with optional filters by client, status, agent, category level 1, open/closed state, date occurred range, or full-text search. " +
        "category_2, category_3, and category_4 are not list filters and are rejected. " +
        "Results are one page. record_count is the total number of matching tickets, not the number of tickets in this page. " +
        "page_no and page_size in the result identify that page.",
      inputSchema: {
        type: "object" as const,
        properties: {
          client_id: {
            type: "number",
          },
          status_id: {
            type: "number",
          },
          agent_id: {
            type: "number",
          },
          open_only: {
            type: "boolean",
          },
          closed_only: {
            type: "boolean",
          },
          dateoccurred_start: {
            type: "string",
            description:
              "ISO-8601 start of the date-occurred window (e.g. 2026-04-06T00:00:00Z). Tickets outside the window are excluded.",
          },
          dateoccurred_end: {
            type: "string",
            description:
              "ISO-8601 end of the date-occurred window. Tickets outside the window are excluded.",
          },
          search: {
            type: "string",
            description: "Full-text search across tickets, in place of a multi-page sweep",
          },
          category_1: {
            type: "string",
            description:
              "Filter by Halo category level 1 only. category_2–category_4 are not list filters. Use halopsa_categories_list to discover values.",
          },
          limit: {
            type: "number",
            description:
              "Page size (default 50). Applied on every page, including the first.",
          },
          page_no: {
            type: "number",
            description:
              "Page number, starting at 1 (default 1). The next page continues directly after this page.",
          },
        },
      },
    },
    {
      name: "halopsa_tickets_get",
      description: "Get ticket details by ID",
      _meta: TICKET_CARD_META,
      inputSchema: {
        type: "object" as const,
        properties: {
          ticket_id: {
            type: "number",
          },
          include_actions: {
            type: "boolean",
            description:
              "Include actions/notes. Each action carries is_private (true when hidden from the end user, e.g. a Private Note).",
          },
          include_private: {
            type: "boolean",
            description:
              "With include_actions, also return private/internal notes (default true). Set false for only end-user-visible actions.",
          },
        },
        required: ["ticket_id"],
      },
    },
    {
      name: "halopsa_tickets_create",
      description: "Create ticket",
      inputSchema: {
        type: "object" as const,
        properties: {
          summary: {
            type: "string",
          },
          details: {
            type: "string",
          },
          client_id: {
            type: "number",
          },
          tickettype_id: {
            type: "number",
          },
          priority_id: {
            type: "number",
          },
          agent_id: {
            type: "number",
          },
          site_id: {
            type: "number",
          },
          category_1: haloCategoryProperty(1),
          category_2: haloCategoryProperty(2),
          category_3: haloCategoryProperty(3),
          category_4: haloCategoryProperty(4),
        },
        required: ["summary", "client_id", "tickettype_id"],
      },
    },
    {
      name: "halopsa_tickets_update",
      description: "Update ticket",
      inputSchema: {
        type: "object" as const,
        properties: {
          ticket_id: {
            type: "number",
          },
          summary: {
            type: "string",
          },
          details: {
            type: "string",
          },
          status_id: {
            type: "number",
          },
          priority_id: {
            type: "number",
          },
          agent_id: {
            type: "number",
          },
          category_1: haloCategoryProperty(1),
          category_2: haloCategoryProperty(2),
          category_3: haloCategoryProperty(3),
          category_4: haloCategoryProperty(4),
        },
        required: ["ticket_id"],
      },
    },
    {
      name: "halopsa_tickets_add_action",
      description:
        "Add note to ticket. Supply time_minutes (preferred) or timetaken in minutes, converted by the server to Halo decimal hours (15 minutes = 0.25 hours). Halo rejects actions with no outcome, so a hidden/private note defaults to outcome \"Private Note\" when not supplied — pass outcome explicitly for a visible note.",
      _meta: TICKET_CARD_META,
      inputSchema: {
        type: "object" as const,
        properties: {
          ticket_id: {
            type: "number",
          },
          note: {
            type: "string",
          },
          outcome: {
            type: "string",
            description:
              "Required by Halo's API for every action; defaults to \"Private Note\" when hidden_from_user is true and this is omitted.",
          },
          time_minutes: {
            type: "number",
            description:
              "Time spent on this action, in minutes. The server converts this to Halo's timetaken as decimal hours (15 minutes → 0.25 hours) before the API call. Preferred over timetaken when both are provided.",
          },
          timetaken: {
            type: "number",
            description:
              "Deprecated alias for time_minutes. Value is minutes, not Halo hours; converted to decimal hours the same way. Prefer time_minutes when both are provided.",
          },
          hidden_from_user: {
            type: "boolean",
          },
        },
        required: ["ticket_id", "note"],
      },
    },
  ];
}

/**
 * Handle a ticket domain tool call
 */
async function handleCall(
  toolName: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const actionTime =
    toolName === "halopsa_tickets_add_action" ? actionTimeHours(args) : {};
  if (actionTime.error) {
    return {
      content: [{ type: "text", text: actionTime.error }],
      isError: true,
    };
  }
  const client = await getClient();

  switch (toolName) {
    case "halopsa_tickets_list": {
      const categories = ticketListCategories(args);
      if (!categories.success) return invalidInput(categories.error);
      const limit = (args.limit as number) || 50;
      // HaloPSA ignores page_size unless page_no is on the same request, and
      // then uses its own page size (50) for that implicit first page. A
      // later page_no=2 starts at offset (page_no-1)*limit, so the records
      // between the short first page and that offset are never returned.
      // Defaulting to page 1 makes `limit` apply on the first call too.
      // count=true asks Halo for the total match count; without it,
      // record_count is the number of tickets in this page on calls where
      // pagination is not fully active, and the total on calls where it is.
      const pageNo = resolvePageNo(args.page_no);
      if (typeof pageNo !== "number") {
        return {
          content: [{ type: "text", text: pageNo.error }],
          isError: true,
        };
      }
      const dateStart = args.dateoccurred_start as string | undefined;
      const dateEnd = args.dateoccurred_end as string | undefined;
      const search = args.search as string | undefined;
      const category1 = categories.data.category_1;
      let openOnly = args.open_only as boolean | undefined;
      const closedOnly = args.closed_only as boolean | undefined;

      const hasFilters =
        args.client_id || args.status_id || args.agent_id || category1 ||
        args.open_only !== undefined || args.closed_only !== undefined ||
        dateStart || dateEnd || search;

      if (!hasFilters) {
        const selection = await elicitSelection(
          "No filters provided. Would you like to narrow the ticket list?",
          "date_range",
          [
            { value: "open", label: "Open tickets only" },
            { value: "today", label: "Today's tickets" },
            { value: "past_week", label: "Past week" },
            { value: "past_month", label: "Past month" },
            { value: "all", label: "All tickets (no filter)" },
          ]
        );

        if (selection === "open") {
          openOnly = true;
        }
      }

      const response = await client.tickets.list({
        client_id: args.client_id as number | undefined,
        status_id: args.status_id as number | undefined,
        agent_id: args.agent_id as number | undefined,
        open_only: openOnly,
        closed_only: closedOnly,
        // Forwarded for the Halo client to translate into
        // datesearch=dateoccured plus startdate/enddate. The wrapper names
        // are not Halo query parameters; sending them unchanged is accepted
        // and then ignored.
        dateoccurred_start: dateStart,
        dateoccurred_end: dateEnd,
        search: search,
        category_1: category1,
        pageSize: limit,
        pageNo: pageNo,
        count: true,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                record_count: response.record_count,
                page_no: pageNo,
                page_size: limit,
                tickets: response.tickets,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "halopsa_tickets_get": {
      const ticketId = args.ticket_id as number;
      const includeActions = args.include_actions as boolean | undefined;

      const ticket = await client.tickets.get(ticketId);

      let actions;
      if (includeActions) {
        const includePrivate = args.include_private !== false;
        // WYREAI-502: ask Halo explicitly for private actions (excludeprivate
        // =false) rather than relying on the server default, and flag each
        // action so callers can tell internal notes from public ones.
        const listParams: StandaloneActionListParams = {
          ticket_id: ticketId,
          excludeprivate: !includePrivate,
        };
        const actionsResponse = await client.actions.list(listParams);
        actions = (actionsResponse.actions ?? []).map(withPrivacyFlag);
        if (!includePrivate) actions = actions.filter((a) => !a.is_private);
      }

      const payload: Record<string, unknown> = includeActions
        ? { ...ticket, actions }
        : { ...ticket };

      // MCP Apps: attach the normalized card payload the ui:// ticket card
      // renders from. Best-effort — a null card just means no UI surface.
      const card = await buildTicketCard(payload, client);
      if (card) payload._card = card;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }

    case "halopsa_tickets_create": {
      const categories = ticketCategories(args);
      if (!categories.success) return invalidInput(categories.error);
      const ticket = await client.tickets.create({
        summary: args.summary as string,
        details: args.details as string | undefined,
        client_id: args.client_id as number,
        tickettype_id: args.tickettype_id as number,
        priority_id: args.priority_id as number | undefined,
        agent_id: args.agent_id as number | undefined,
        site_id: args.site_id as number | undefined,
        category_1: categories.data.category_1,
        category_2: categories.data.category_2,
        category_3: categories.data.category_3,
        category_4: categories.data.category_4,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(ticket, null, 2) }],
      };
    }

    case "halopsa_tickets_update": {
      const categories = ticketCategories(args);
      if (!categories.success) return invalidInput(categories.error);
      const ticketId = args.ticket_id as number;
      const data = {
        summary: args.summary as string | undefined,
        details: args.details as string | undefined,
        status_id: args.status_id as number | undefined,
        priority_id: args.priority_id as number | undefined,
        agent_id: args.agent_id as number | undefined,
        category_1: categories.data.category_1,
        category_2: categories.data.category_2,
        category_3: categories.data.category_3,
        category_4: categories.data.category_4,
      };
      const receiptsEnabled = changeReceiptsEnabled();
      let before: Ticket | null = null;
      if (receiptsEnabled) {
        try {
          before = await client.tickets.get(ticketId);
        } catch (err) {
          console.error(`Could not read ticket before update for change receipt. ${safeErrorDetail(err)}`);
        }
      }

      const ticket = await client.tickets.update(ticketId, data);
      const result: CallToolResult = {
        content: [{ type: "text", text: JSON.stringify(ticket, null, 2) }],
      };
      if (!receiptsEnabled) return result;

      const beforeTicket = before;
      return withReceipt(result, () => {
        const fields = Object.keys(data) as (keyof typeof data)[];
        const changedFields = fields.filter((field) => data[field] !== undefined &&
          (beforeTicket == null || !valuesEqual(field, beforeTicket[field], ticket[field])));
        const warnings = [];
        if (changedFields.includes("status_id")) warnings.push("status_change_may_notify");
        if (changedFields.includes("agent_id")) warnings.push("assignment_change_may_notify");

        return buildReceipt({
          vendor: "halopsa",
          tool: toolName,
          operation: "update",
          entity: { type: "Ticket", id: ticketId },
          changedFields,
          reversible: false,
          reason: beforeTicket == null ? "before_state_unavailable"
            : changedFields.length ? "revert_tool_pending" : "no_change",
          warnings,
          undo: null,
        });
      });
    }

    case "halopsa_tickets_add_action": {
      const ticketId = args.ticket_id as number;
      const hiddenFromUser = args.hidden_from_user as boolean | undefined;
      const outcome =
        (args.outcome as string | undefined) ??
        (hiddenFromUser ? "Private Note" : undefined);
      const data = {
        note: args.note as string,
        outcome,
        timetaken: actionTime.hours,
        hiddenfromuser: hiddenFromUser,
      };
      const action = await client.actions.create({ ticket_id: ticketId, ...data });
      const result: CallToolResult = {
        content: [{ type: "text", text: JSON.stringify(action, null, 2) }],
      };
      if (!changeReceiptsEnabled()) return result;

      return withReceipt(result, () => buildReceipt({
        vendor: "halopsa",
        tool: toolName,
        operation: "action",
        entity: { type: "Action", id: action?.id ?? null, parentType: "Ticket", parentId: ticketId },
        changedFields: Object.keys(data).filter((field) => data[field as keyof typeof data] !== undefined),
        reversible: false,
        reason: (data.timetaken ?? 0) > 0 ? "time_logged" : "notification_may_have_sent",
        undo: null,
      }));
    }

    default:
      return {
        content: [{ type: "text", text: `Unknown ticket tool: ${toolName}` }],
        isError: true,
      };
  }
}

function withReceipt(
  result: CallToolResult,
  createReceipt: () => ReturnType<typeof buildReceipt>
): CallToolResult {
  try {
    result._meta = { [RECEIPT_META_KEY]: createReceipt() };
  } catch (err) {
    console.error(`Could not build ticket change receipt. ${safeErrorDetail(err)}`);
  }
  return result;
}

/**
 * Page 1 is the default. Any other value must be a whole number of at least 1.
 * Zero, fractions, and non-numbers are rejected here so they never become a
 * Halo request.
 */
function resolvePageNo(
  value: unknown
): number | { error: string } {
  if (value === undefined) return 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return {
      error: "page_no must be an integer greater than or equal to 1",
    };
  }
  return value;
}

export const ticketsHandler: DomainHandler = {
  getTools,
  handleCall,
};

/**
 * Halo marks an internal/private action with `hiddenfromuser: true` (the
 * "Private Note" action type defaults to it). Expose a plain is_private flag.
 */
export function withPrivacyFlag<T extends { hiddenfromuser?: unknown }>(
  action: T
): T & { is_private: boolean } {
  return { ...action, is_private: action?.hiddenfromuser === true };
}
