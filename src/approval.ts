import { createHash, randomUUID } from "node:crypto";

export type RequestStatus = "pending" | "approved" | "denied" | "executed" | "expired";

export interface WriteRequest {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  argsHash: string;
  summary: string;
  status: RequestStatus;
  createdAt: number;
  decidedAt?: number;
  decidedBy?: string;
  reason?: string;
}

export type AuditEvent = "proposed" | "approved" | "denied" | "executed" | "rejected" | "throttled";

export interface AuditEntry {
  at: number;
  requestId: string;
  event: AuditEvent;
  by: string;
  detail: string;
}

export class ApprovalError extends Error {}

export interface RateLimit {
  /** Most requests one tool may propose inside the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface GateOptions {
  /** How long a request stays valid, from when it was proposed. Default 15 minutes. */
  ttlMs?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Per-tool cap on proposals: at most `limit` in any `windowMs`. Off unless set. */
  rateLimit?: RateLimit;
}

/** Stable hash of a flat argument object, so approved arguments can't be swapped later. */
export function hashArgs(args: Record<string, unknown>): string {
  const stable = JSON.stringify(args, Object.keys(args).sort());
  return createHash("sha256").update(stable).digest("hex");
}

/**
 * Holds write requests until a named person approves or denies them.
 *
 * The agent can propose and, once approved, execute. It can never approve:
 * approve() and deny() are not exposed as tools, they sit behind your own UI.
 */
export class ApprovalGate {
  readonly audit: AuditEntry[] = [];
  private readonly requests = new Map<string, WriteRequest>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly rateLimit?: RateLimit;
  private readonly proposals = new Map<string, number[]>();

  constructor(opts: GateOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 15 * 60_000;
    this.now = opts.now ?? Date.now;
    this.rateLimit = opts.rateLimit;
  }

  propose(tool: string, args: Record<string, unknown>, summary: string, by = "agent"): WriteRequest {
    this.throttle(tool, by);
    const req: WriteRequest = {
      id: randomUUID(),
      tool,
      args: { ...args },
      argsHash: hashArgs(args),
      summary,
      status: "pending",
      createdAt: this.now(),
    };
    this.requests.set(req.id, req);
    this.log(req.id, "proposed", by, summary);
    return { ...req };
  }

  approve(id: string, approver: string): WriteRequest {
    return this.decide(id, approver, "approved");
  }

  deny(id: string, approver: string, reason = ""): WriteRequest {
    return this.decide(id, approver, "denied", reason);
  }

  get(id: string): WriteRequest | undefined {
    const req = this.requests.get(id);
    if (!req) return undefined;
    this.expireIfStale(req);
    return { ...req };
  }

  /** Every request, newest first, for the screen a person approves from. */
  list(): WriteRequest[] {
    return [...this.requests.values()]
      .map((req) => {
        this.expireIfStale(req);
        return { ...req };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Marks an approved request as used. Throws unless it is approved, not
   * expired, not used before, and for exactly this tool and these arguments.
   */
  consume(id: string, tool: string, args: Record<string, unknown>, by = "agent"): WriteRequest {
    const req = this.requests.get(id);
    if (!req) return this.reject(id, by, "unknown request");
    this.expireIfStale(req);
    if (req.status !== "approved") {
      return this.reject(id, by, `request is ${req.status}, not approved`);
    }
    if (req.tool !== tool || req.argsHash !== hashArgs(args)) {
      return this.reject(id, by, "tool or arguments differ from what was approved");
    }
    req.status = "executed";
    this.log(id, "executed", by, req.summary);
    return { ...req };
  }

  private decide(id: string, by: string, status: "approved" | "denied", reason = ""): WriteRequest {
    if (!by.trim() || by.trim().toLowerCase() === "agent") {
      throw new ApprovalError("a named person has to make this decision");
    }
    const req = this.requests.get(id);
    if (!req) throw new ApprovalError(`unknown request ${id}`);
    this.expireIfStale(req);
    if (req.status !== "pending") {
      throw new ApprovalError(`request is already ${req.status}`);
    }
    req.status = status;
    req.decidedAt = this.now();
    req.decidedBy = by;
    if (reason) req.reason = reason;
    this.log(id, status, by, reason || req.summary);
    return { ...req };
  }

  /**
   * Refuses a proposal when its tool already hit the rate limit. Every state
   * counts against the limit, not just pending: a denied request an agent
   * keeps re-proposing is exactly the flood this is for.
   */
  private throttle(tool: string, by: string): void {
    if (!this.rateLimit) return;
    const { limit, windowMs } = this.rateLimit;
    const recent = (this.proposals.get(tool) ?? []).filter((t) => this.now() - t < windowMs);
    if (recent.length >= limit) {
      this.proposals.set(tool, recent);
      const why = `${tool} was proposed ${limit} times in the last ${windowMs} ms; try again later`;
      this.log("", "throttled", by, why);
      throw new ApprovalError(why);
    }
    recent.push(this.now());
    this.proposals.set(tool, recent);
  }

  private reject(id: string, by: string, why: string): never {
    this.log(id, "rejected", by, why);
    throw new ApprovalError(why);
  }

  private expireIfStale(req: WriteRequest): void {
    const live = req.status === "pending" || req.status === "approved";
    if (live && this.now() - req.createdAt > this.ttlMs) {
      req.status = "expired";
    }
  }

  private log(requestId: string, event: AuditEvent, by: string, detail: string): void {
    this.audit.push({ at: this.now(), requestId, event, by, detail });
  }
}
