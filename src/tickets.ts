export interface Ticket {
  id: string;
  title: string;
  status: "open" | "closed";
  assignee: string | null;
  closeReason?: string;
}

/** A tiny in-memory ticket system standing in for a real one. */
export class TicketStore {
  private readonly tickets = new Map<string, Ticket>();

  constructor(seed: Ticket[] = []) {
    for (const t of seed) this.tickets.set(t.id, { ...t });
  }

  list(status?: Ticket["status"]): Ticket[] {
    return [...this.tickets.values()]
      .filter((t) => !status || t.status === status)
      .map((t) => ({ ...t }));
  }

  get(id: string): Ticket | undefined {
    const t = this.tickets.get(id);
    return t ? { ...t } : undefined;
  }

  close(id: string, reason: string): Ticket {
    const t = this.mustGet(id);
    if (t.status === "closed") throw new Error(`${id} is already closed`);
    t.status = "closed";
    t.closeReason = reason;
    return { ...t };
  }

  assign(id: string, assignee: string): Ticket {
    const t = this.mustGet(id);
    t.assignee = assignee;
    return { ...t };
  }

  private mustGet(id: string): Ticket {
    const t = this.tickets.get(id);
    if (!t) throw new Error(`no ticket ${id}`);
    return t;
  }
}

export const SAMPLE_TICKETS: Ticket[] = [
  { id: "T-101", title: "Checkout page times out for some users", status: "open", assignee: null },
  { id: "T-102", title: "Duplicate welcome emails", status: "open", assignee: "sara" },
  { id: "T-103", title: "Typo on the pricing page", status: "closed", assignee: "omar", closeReason: "fixed in 2.4.1" },
];
