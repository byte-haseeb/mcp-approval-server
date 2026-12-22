import { request } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpToolSource } from "@tensorpass/aiconnect/mcp";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalGate } from "../src/approval";
import { createHttpApp } from "../src/http";
import { SAMPLE_TICKETS, TicketStore } from "../src/tickets";

const apps: Server[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) {
    app.closeAllConnections();
    app.close();
  }
});

/** Starts the app on a free port and reads its tools the way an AI Connect chat does. */
async function start() {
  const gate = new ApprovalGate();
  const app = createHttpApp(new TicketStore(SAMPLE_TICKETS), gate);
  apps.push(app);
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const { port } = app.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const tools = new McpToolSource(`${base}/api/mcp`, "approval-test", { announce: false });
  const call = async (name: string, args: Record<string, unknown>) => {
    const out = await tools.callTool(name, args);
    return typeof out === "string" ? out : JSON.stringify(out);
  };
  return { gate, base, port, tools, call };
}

function decide(base: string, id: string, action: "approve" | "deny", body: Record<string, unknown>) {
  return fetch(`${base}/api/requests/${id}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function proposeClose(call: (name: string, args: Record<string, unknown>) => Promise<string>) {
  const proposal = await call("close_ticket", { id: "T-101", reason: "fixed by raising the timeout" });
  const id = /"request_id":\s*"([0-9a-f-]{36})"/.exec(proposal)?.[1];
  expect(id, proposal).toBeTruthy();
  return id as string;
}

describe("as an AI Connect site", () => {
  it("gives AI Connect's tool client the six tools", async () => {
    const { tools } = await start();
    const listed = await tools.listTools();
    expect(listed.map((t) => t.name).sort()).toEqual([
      "assign_ticket",
      "close_ticket",
      "execute_request",
      "get_ticket",
      "list_tickets",
      "request_status",
    ]);
    expect(listed.every((t) => t.description.length > 0)).toBe(true);
  });

  it("runs a write only after a person approved it on the panel's route", async () => {
    const { base, call } = await start();
    const id = await proposeClose(call);

    const early = await call("execute_request", { request_id: id });
    expect(early).toContain("not approved");
    expect(await call("get_ticket", { id: "T-101" })).toContain('"status": "open"');

    const approved = await decide(base, id, "approve", { by: "sara" });
    expect(approved.status).toBe(200);

    expect(await call("execute_request", { request_id: id })).toContain('"status": "executed"');
    expect(await call("get_ticket", { id: "T-101" })).toContain('"status": "closed"');
  });

  it("refuses an approval with no name or signed by the agent", async () => {
    const { gate, base, call } = await start();
    const id = await proposeClose(call);

    expect((await decide(base, id, "approve", { by: "agent" })).status).toBe(400);
    expect((await decide(base, id, "approve", {})).status).toBe(400);
    expect(gate.get(id)?.status).toBe("pending");
  });

  it("leaves the ticket open after a denial", async () => {
    const { base, call } = await start();
    const id = await proposeClose(call);

    expect((await decide(base, id, "deny", { by: "omar", reason: "not fixed yet" })).status).toBe(200);
    expect(await call("execute_request", { request_id: id })).toContain("not approved");
    expect(await call("get_ticket", { id: "T-101" })).toContain('"status": "open"');
  });

  it("refuses a decision posted from another site", async () => {
    const { gate, port, call } = await start();
    const id = await proposeClose(call);

    // node:http here, so the Origin header goes out exactly as written.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: `/api/requests/${id}/approve`,
          method: "POST",
          headers: { origin: "https://elsewhere.example", "content-type": "application/json" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ by: "sara" }));
    });

    expect(status).toBe(403);
    expect(gate.get(id)?.status).toBe("pending");
  });

  it("lists requests for the approvals panel and serves the page", async () => {
    const { base, call } = await start();
    const id = await proposeClose(call);

    const { requests } = (await (await fetch(`${base}/api/requests`)).json()) as {
      requests: Array<{ id: string; status: string; summary: string }>;
    };
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ id, status: "pending" });
    expect(requests[0].summary).toContain("T-101");

    const page = await (await fetch(base)).text();
    expect(page).toContain("<aiconnect-chat");
    expect(page).toContain('mcp="/api/mcp"');
  });
});
