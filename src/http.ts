import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ApprovalError, ApprovalGate } from "./approval.js";
import { createServer } from "./server.js";
import { TicketStore } from "./tickets.js";

const PAGE = new URL("../web/index.html", import.meta.url);
const DECISION = /^\/api\/requests\/([0-9a-f-]{36})\/(approve|deny)$/;
const MAX_BODY_CHARS = 10_000;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * A browser on another site sends that site's Origin, and it gets 403.
 * Clients that send no Origin (Node, curl) and this server's own page pass.
 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  req.setEncoding("utf8");
  let raw = "";
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > MAX_BODY_CHARS) throw new ApprovalError("request body is too large");
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApprovalError("request body is not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApprovalError("request body is not a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Stateless Streamable HTTP: a new MCP server and transport for each request,
 * all sharing one ticket store and one approval gate.
 */
async function handleMcp(req: IncomingMessage, res: ServerResponse, store: TicketStore, gate: ApprovalGate) {
  const server = createServer(store, gate);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

/** The person's side. These routes are plain HTTP, so the model has no tool that reaches them. */
async function handleDecision(req: IncomingMessage, res: ServerResponse, gate: ApprovalGate, id: string, action: string) {
  try {
    const body = await readJson(req);
    const by = typeof body.by === "string" ? body.by : "";
    const reason = typeof body.reason === "string" ? body.reason : "";
    const decided = action === "approve" ? gate.approve(id, by) : gate.deny(id, by, reason);
    sendJson(res, 200, decided);
  } catch (e) {
    if (!(e instanceof ApprovalError)) throw e;
    sendJson(res, 400, { error: e.message });
  }
}

async function route(req: IncomingMessage, res: ServerResponse, store: TicketStore, gate: ApprovalGate) {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname.startsWith("/api/") && !sameOrigin(req)) {
    return sendJson(res, 403, { error: "requests from another origin are refused" });
  }
  if (pathname === "/api/mcp") {
    return handleMcp(req, res, store, gate);
  }
  if (pathname === "/api/tickets" && req.method === "GET") {
    return sendJson(res, 200, { tickets: store.list() });
  }
  if (pathname === "/api/requests" && req.method === "GET") {
    return sendJson(res, 200, { requests: gate.list(), audit: gate.audit });
  }
  const decision = DECISION.exec(pathname);
  if (decision && req.method === "POST") {
    return handleDecision(req, res, gate, decision[1], decision[2]);
  }
  if (pathname === "/" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(await readFile(PAGE));
    return;
  }
  sendJson(res, 404, { error: "not found" });
}

/**
 * The ticket desk as a web app: the page, the MCP server at /api/mcp for the
 * chat on that page, and the routes the approvals panel calls.
 */
export function createHttpApp(store: TicketStore, gate: ApprovalGate): Server {
  return createHttpServer((req, res) => {
    route(req, res, store, gate).catch((e: unknown) => {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
}
