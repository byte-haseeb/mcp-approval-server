import { ApprovalGate } from "./approval.js";
import { TicketStore } from "./tickets.js";

export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string };

const ok = (data: unknown): ToolResult => ({ ok: true, data });
const fail = (e: unknown): ToolResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

/**
 * Tool handlers as plain functions, so they can be tested without MCP.
 * Read tools answer straight away. Write tools only create a request; the
 * change happens in execute_request, after a person has approved it.
 */
export function createTools(store: TicketStore, gate: ApprovalGate) {
  function propose(tool: string, args: Record<string, unknown>, summary: string, check: () => void): ToolResult {
    try {
      check();
      const req = gate.propose(tool, args, summary);
      return ok({
        status: "pending_approval",
        request_id: req.id,
        summary,
        next: "Nothing has changed yet. A person has to approve this request, then call execute_request with this request_id.",
      });
    } catch (e) {
      return fail(e);
    }
  }

  function requireTicket(id: string, mustBeOpen = false): void {
    const t = store.get(id);
    if (!t) throw new Error(`no ticket ${id}`);
    if (mustBeOpen && t.status !== "open") throw new Error(`${id} is already ${t.status}`);
  }

  return {
    list_tickets(args: { status?: "open" | "closed" }): ToolResult {
      return ok(store.list(args.status));
    },

    get_ticket(args: { id: string }): ToolResult {
      const t = store.get(args.id);
      return t ? ok(t) : fail(`no ticket ${args.id}`);
    },

    close_ticket(args: { id: string; reason: string }): ToolResult {
      return propose("close_ticket", args, `Close ${args.id} (reason: ${args.reason})`, () =>
        requireTicket(args.id, true),
      );
    },

    assign_ticket(args: { id: string; assignee: string }): ToolResult {
      return propose("assign_ticket", args, `Assign ${args.id} to ${args.assignee}`, () => requireTicket(args.id));
    },

    request_status(args: { request_id: string }): ToolResult {
      const r = gate.get(args.request_id);
      if (!r) return fail("unknown request");
      return ok({ status: r.status, summary: r.summary, decided_by: r.decidedBy ?? null, reason: r.reason ?? null });
    },

    execute_request(args: { request_id: string }): ToolResult {
      const r = gate.get(args.request_id);
      if (!r) return fail("unknown request");
      try {
        // Runs the stored arguments, never new ones from the caller.
        const used = gate.consume(r.id, r.tool, r.args);
        const a = used.args;
        const result =
          used.tool === "close_ticket"
            ? store.close(String(a.id), String(a.reason))
            : store.assign(String(a.id), String(a.assignee));
        return ok({ status: "executed", result });
      } catch (e) {
        return fail(e);
      }
    },
  };
}
