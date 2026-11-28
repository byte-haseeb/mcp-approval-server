// End-to-end walk-through: an MCP client (standing in for the agent) talks to
// the server over an in-memory transport, and a "person" approves in between.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ApprovalGate } from "./approval.js";
import { SAMPLE_TICKETS, TicketStore } from "./tickets.js";
import { createServer } from "./server.js";

type TextResult = { content?: Array<{ type: string; text?: string }>; isError?: boolean };

const gate = new ApprovalGate();
const server = createServer(new TicketStore(SAMPLE_TICKETS), gate);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);

const client = new Client({ name: "demo-agent", version: "0.1.0" });
await client.connect(clientSide);

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const res = (await client.callTool({ name, arguments: args })) as unknown as TextResult;
  const text = res.content?.[0]?.text ?? "";
  console.log(`\n> agent calls ${name} ${JSON.stringify(args)}${res.isError ? "  [refused]" : ""}\n${text}`);
  return text;
}

await call("list_tickets", { status: "open" });

const proposal = JSON.parse(await call("close_ticket", { id: "T-101", reason: "fixed by raising the gateway timeout" }));

await call("execute_request", { request_id: proposal.request_id }); // refused: nobody approved yet

gate.approve(proposal.request_id, "sara (on-call)");
console.log(`\n[person] sara (on-call) approved: ${proposal.summary}`);

await call("execute_request", { request_id: proposal.request_id }); // runs
await call("execute_request", { request_id: proposal.request_id }); // refused: already used

console.log("\nAudit log:");
for (const e of gate.audit) {
  console.log(`  ${e.event.padEnd(9)} ${e.by.padEnd(16)} ${e.detail}`);
}

await client.close();
