# mcp-approval-server

[![ci](https://github.com/byte-haseeb/mcp-approval-server/actions/workflows/ci.yml/badge.svg)](https://github.com/byte-haseeb/mcp-approval-server/actions/workflows/ci.yml)

An MCP tool server where the agent can read whatever it needs, but every change waits for a named person to approve it.

I've built operations copilots that work like this for clients. That code is under NDA, so this is a small version written from scratch to show the pattern. The "system" here is a toy ticket store.

## The rule

| Tool | Kind | What happens |
|---|---|---|
| `list_tickets`, `get_ticket` | read | Answers straight away. |
| `close_ticket`, `assign_ticket` | write | Creates a **request** and changes nothing. |
| `request_status` | read | Pending, approved, denied, executed or expired. |
| `execute_request` | write | Runs the request only if a person approved it, it hasn't expired, and it hasn't been used. |

There is no "approve" tool. The agent can't approve its own request. Approval sits behind your own UI and calls `gate.approve(id, "name")`, and an approver called "agent" or left blank is refused.

A few more guarantees, all covered by tests:

- `execute_request` runs the **stored** arguments, so the agent can't get "close T-101" approved and then run "close T-102".
- Requests expire after 15 minutes by default.
- Each request runs once.
- Every step (proposed, approved, denied, executed, rejected) goes into an audit log with who did it.
- Write tools check the ticket exists before creating a request, so people aren't asked to approve something impossible.
- Input is validated with zod before it reaches a handler.
- A rate limit per tool, off by default: pass `rateLimit: { limit, windowMs }` to the gate and each tool can only propose so many requests per window. An agent stuck in a loop gets told to try later instead of flooding the queue a person approves from, and every throttled proposal lands in the audit log.

## Demo

```
npm install
npm run demo
```

The demo plays the agent through a real MCP client, over an in-memory transport:

```
> agent calls close_ticket {"id":"T-101","reason":"fixed by raising the gateway timeout"}
  status: pending_approval ...
> agent calls execute_request {...}  [refused]
  request is pending, not approved
[person] sara (on-call) approved: Close T-101 (reason: fixed by raising the gateway timeout)
> agent calls execute_request {...}
  status: executed ...
> agent calls execute_request {...}  [refused]
  request is executed, not approved
```

followed by the audit log.

## As a web page, with an AI Connect chat

```
npm install
npm start
```

This starts a ticket desk on http://localhost:7120. The chat on the page is [AI Connect](https://github.com/tensorpass/aiconnect), TensorPass's open source SDK. It reads this server's tools from `/api/mcp` over Streamable HTTP, and each answer runs on the visitor's own ChatGPT, Claude or Gemini account through AI Wallet, so the page holds no model key.

Ask the chat to close T-101. It calls `close_ticket`, and the request shows up in the panel beside the chat. Nothing changes until you type your name and press Approve. The chat can then call `execute_request`.

The panel posts to `/api/requests/<id>/approve` and `/deny`. Those are plain HTTP routes, and the model only has the six MCP tools, so it has no way to approve its own request. A decision posted from another site's page gets 403.

Two limits to know about. The approval routes have no login here, so the server listens on 127.0.0.1 only; a real deployment puts them behind the staff login. And I could only test the server side in CI: `test/http.test.ts` starts the server and drives it with AI Connect's own tool client, `McpToolSource`, through list, propose, approve and execute. The chat in a browser needs AI Wallet with an account connected, and CI has neither.

## Tests

```
npm test          # vitest: gate rules, the full flow over MCP, and the same flow over HTTP
npm run typecheck
```

CI runs both, plus the demo, on every push.

## Layout

- `src/approval.ts`: the approval gate (requests, expiry, argument hashing, rate limit, audit log)
- `src/tools.ts`: tool handlers as plain functions, easy to test
- `src/server.ts`: MCP wiring with `@modelcontextprotocol/sdk`
- `src/http.ts`: the web app (the page, the MCP server at `/api/mcp`, the approval routes)
- `src/serve.ts`: starts the web app on port 7120
- `web/index.html`: the page, with the AI Connect chat and the approvals panel
- `src/tickets.ts`: the toy ticket store
- `src/demo.ts`: the end-to-end walk-through

## License

MIT
