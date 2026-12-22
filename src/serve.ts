import { ApprovalGate } from "./approval.js";
import { createHttpApp } from "./http.js";
import { SAMPLE_TICKETS, TicketStore } from "./tickets.js";

const PORT = Number(process.env.PORT ?? 7120);

// Five proposals a minute per tool, so a model stuck in a loop can't flood the approvals panel.
const gate = new ApprovalGate({ rateLimit: { limit: 5, windowMs: 60_000 } });

// Bound to this computer only: the approval routes have no login in this demo.
createHttpApp(new TicketStore(SAMPLE_TICKETS), gate).listen(PORT, "127.0.0.1", () => {
  console.log(`Ticket desk on http://localhost:${PORT}`);
});
