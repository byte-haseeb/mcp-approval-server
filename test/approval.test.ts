import { describe, expect, it } from "vitest";
import { ApprovalError, ApprovalGate } from "../src/approval";
import { SAMPLE_TICKETS, TicketStore } from "../src/tickets";
import { createTools } from "../src/tools";

function setup(now?: () => number) {
  const store = new TicketStore(SAMPLE_TICKETS);
  const gate = new ApprovalGate({ ttlMs: 60_000, now });
  return { store, gate, tools: createTools(store, gate) };
}

function requestId(result: ReturnType<ReturnType<typeof createTools>["close_ticket"]>): string {
  if (!result.ok) throw new Error(result.error);
  return (result.data as { request_id: string }).request_id;
}

describe("write tools", () => {
  it("only create a request; nothing changes before approval", () => {
    const { store, tools } = setup();
    const res = tools.close_ticket({ id: "T-101", reason: "fixed" });
    expect(res.ok).toBe(true);
    expect((res as { data: { status: string } }).data.status).toBe("pending_approval");
    expect(store.get("T-101")?.status).toBe("open");
  });

  it("refuse to execute a request nobody approved", () => {
    const { store, tools } = setup();
    const id = requestId(tools.close_ticket({ id: "T-101", reason: "fixed" }));
    const res = tools.execute_request({ request_id: id });
    expect(res).toEqual({ ok: false, error: "request is pending, not approved" });
    expect(store.get("T-101")?.status).toBe("open");
  });

  it("execute exactly once after a person approves", () => {
    const { store, gate, tools } = setup();
    const id = requestId(tools.close_ticket({ id: "T-101", reason: "fixed" }));
    gate.approve(id, "sara");

    expect(tools.execute_request({ request_id: id }).ok).toBe(true);
    expect(store.get("T-101")).toMatchObject({ status: "closed", closeReason: "fixed" });

    const again = tools.execute_request({ request_id: id });
    expect(again).toEqual({ ok: false, error: "request is executed, not approved" });
  });

  it("stay blocked after a denial", () => {
    const { store, gate, tools } = setup();
    const id = requestId(tools.assign_ticket({ id: "T-102", assignee: "omar" }));
    gate.deny(id, "sara", "omar is on leave");
    expect(tools.execute_request({ request_id: id }).ok).toBe(false);
    expect(store.get("T-102")?.assignee).toBe("sara");
    expect(tools.request_status({ request_id: id })).toMatchObject({
      ok: true,
      data: { status: "denied", decided_by: "sara", reason: "omar is on leave" },
    });
  });

  it("check the ticket before creating a request", () => {
    const { gate, tools } = setup();
    expect(tools.close_ticket({ id: "T-103", reason: "dup" })).toEqual({ ok: false, error: "T-103 is already closed" });
    expect(tools.assign_ticket({ id: "T-999", assignee: "x" })).toEqual({ ok: false, error: "no ticket T-999" });
    expect(gate.audit).toHaveLength(0);
  });
});

describe("rate limit", () => {
  function limitedSetup(now: () => number) {
    const store = new TicketStore(SAMPLE_TICKETS);
    const gate = new ApprovalGate({ ttlMs: 60_000, now, rateLimit: { limit: 2, windowMs: 10_000 } });
    return { store, gate, tools: createTools(store, gate) };
  }

  it("refuses the third request for one tool inside the window", () => {
    const { gate, tools } = limitedSetup(() => 0);
    expect(tools.assign_ticket({ id: "T-101", assignee: "sara" }).ok).toBe(true);
    expect(tools.assign_ticket({ id: "T-101", assignee: "omar" }).ok).toBe(true);
    expect(tools.assign_ticket({ id: "T-101", assignee: "li" })).toEqual({
      ok: false,
      error: "assign_ticket was proposed 2 times in the last 10000 ms; try again later",
    });
    expect(gate.audit[gate.audit.length - 1]).toMatchObject({ event: "throttled", by: "agent" });
  });

  it("counts each tool on its own", () => {
    const { tools } = limitedSetup(() => 0);
    tools.assign_ticket({ id: "T-101", assignee: "sara" });
    tools.assign_ticket({ id: "T-101", assignee: "omar" });
    expect(tools.close_ticket({ id: "T-101", reason: "fixed" }).ok).toBe(true);
  });

  it("lets the tool through again once the window has passed", () => {
    let clock = 0;
    const { tools } = limitedSetup(() => clock);
    tools.assign_ticket({ id: "T-101", assignee: "sara" });
    tools.assign_ticket({ id: "T-101", assignee: "omar" });
    expect(tools.assign_ticket({ id: "T-102", assignee: "li" }).ok).toBe(false);
    clock = 10_001;
    expect(tools.assign_ticket({ id: "T-102", assignee: "li" }).ok).toBe(true);
  });

  it("is off unless configured", () => {
    const { tools } = setup();
    for (let i = 0; i < 20; i++) {
      expect(tools.assign_ticket({ id: "T-101", assignee: "sara" }).ok).toBe(true);
    }
  });
});

describe("approval gate", () => {
  it("does not let the agent approve its own request", () => {
    const { gate } = setup();
    const req = gate.propose("close_ticket", { id: "T-101", reason: "x" }, "Close T-101");
    expect(() => gate.approve(req.id, "agent")).toThrow(ApprovalError);
    expect(() => gate.approve(req.id, "  ")).toThrow(ApprovalError);
  });

  it("expires requests that sit too long", () => {
    let clock = 0;
    const { gate, tools } = setup(() => clock);
    const id = requestId(tools.close_ticket({ id: "T-101", reason: "fixed" }));
    gate.approve(id, "sara");
    clock = 60_001;
    expect(tools.execute_request({ request_id: id })).toEqual({ ok: false, error: "request is expired, not approved" });
  });

  it("refuses arguments that differ from what was approved", () => {
    const { gate } = setup();
    const req = gate.propose("close_ticket", { id: "T-101", reason: "fixed" }, "Close T-101");
    gate.approve(req.id, "sara");
    expect(() => gate.consume(req.id, "close_ticket", { id: "T-102", reason: "fixed" })).toThrow(
      "tool or arguments differ from what was approved",
    );
  });

  it("keeps an audit trail of every step", () => {
    const { gate, tools } = setup();
    const id = requestId(tools.close_ticket({ id: "T-101", reason: "fixed" }));
    tools.execute_request({ request_id: id });
    gate.approve(id, "sara");
    tools.execute_request({ request_id: id });
    expect(gate.audit.map((e) => [e.event, e.by])).toEqual([
      ["proposed", "agent"],
      ["rejected", "agent"],
      ["approved", "sara"],
      ["executed", "agent"],
    ]);
  });
});
