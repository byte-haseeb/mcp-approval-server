import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { ApprovalGate } from "../src/approval";
import { createServer } from "../src/server";
import { SAMPLE_TICKETS, TicketStore } from "../src/tickets";

type TextResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

async function connect() {
  const gate = new ApprovalGate();
  const server = createServer(new TicketStore(SAMPLE_TICKETS), gate);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test-agent", version: "0.0.1" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as unknown as TextResult;
  return { gate, client, call };
}

describe("over MCP", () => {
  it("lists the read and write tools", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "assign_ticket",
      "close_ticket",
      "execute_request",
      "get_ticket",
      "list_tickets",
      "request_status",
    ]);
  });

  it("goes from proposal to approval to execution", async () => {
    const { gate, call } = await connect();

    const proposal = await call("close_ticket", { id: "T-101", reason: "fixed by raising the timeout" });
    expect(proposal.isError).toBeFalsy();
    const { request_id } = JSON.parse(proposal.content[0].text);

    const early = await call("execute_request", { request_id });
    expect(early.isError).toBe(true);

    gate.approve(request_id, "sara");
    const done = await call("execute_request", { request_id });
    expect(done.isError).toBeFalsy();

    const ticket = await call("get_ticket", { id: "T-101" });
    expect(JSON.parse(ticket.content[0].text).status).toBe("closed");
  });

  it("rejects bad input before it reaches the handlers", async () => {
    const { call } = await connect();
    // Depending on the SDK version, invalid arguments come back either as an
    // error result or as a rejected call. Either way nothing is proposed.
    const refused = await call("close_ticket", { id: "T-101", reason: "x" }).then(
      (res) => res.isError === true,
      () => true,
    );
    expect(refused).toBe(true);
  });
});
