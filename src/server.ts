import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApprovalGate } from "./approval.js";
import { TicketStore } from "./tickets.js";
import { createTools, type ToolResult } from "./tools.js";

function toMcp(result: ToolResult) {
  if (result.ok) {
    return { content: [{ type: "text" as const, text: JSON.stringify(result.data, null, 2) }] };
  }
  return { content: [{ type: "text" as const, text: result.error }], isError: true };
}

/** Wires the tool handlers into an MCP server. */
export function createServer(store: TicketStore, gate: ApprovalGate): McpServer {
  const tools = createTools(store, gate);
  const server = new McpServer({ name: "mcp-approval-server", version: "0.1.0" });

  server.tool(
    "list_tickets",
    "List support tickets, optionally by status. Read-only.",
    { status: z.enum(["open", "closed"]).optional() },
    async (args) => toMcp(tools.list_tickets(args)),
  );

  server.tool(
    "get_ticket",
    "Get one ticket by id. Read-only.",
    { id: z.string() },
    async (args) => toMcp(tools.get_ticket(args)),
  );

  server.tool(
    "close_ticket",
    "Ask to close a ticket. Nothing changes until a person approves the request.",
    { id: z.string(), reason: z.string().min(3) },
    async (args) => toMcp(tools.close_ticket(args)),
  );

  server.tool(
    "assign_ticket",
    "Ask to assign a ticket to someone. Nothing changes until a person approves the request.",
    { id: z.string(), assignee: z.string().min(1) },
    async (args) => toMcp(tools.assign_ticket(args)),
  );

  server.tool(
    "request_status",
    "Check whether a write request is pending, approved, denied, executed or expired.",
    { request_id: z.string() },
    async (args) => toMcp(tools.request_status(args)),
  );

  server.tool(
    "execute_request",
    "Carry out a write request after a person has approved it. Uses exactly the arguments that were approved.",
    { request_id: z.string() },
    async (args) => toMcp(tools.execute_request(args)),
  );

  return server;
}
