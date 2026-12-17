# Step 08: local API for the dashboard

Follow `tirion/RULES.md`. No web framework: `node:http` only.

## Build

`src/server.ts` and `npm run api` (default `127.0.0.1:4317`, port from `NS_API_PORT`):

- Read-only endpoints backed by the real files and queue, never by fixtures:
  `GET /api/status` (heartbeat, worker stats, uptime, tokens, cost),
  `GET /api/tasks` (queue items by state), `GET /api/ledger?taskId=`,
  `GET /api/logs?since=&limit=` (parsed run log lines), `GET /api/findings`,
  `GET /api/proposals`, `GET /api/quality-gate` (cached 60 s),
  `GET /api/health-score`, `GET /api/reports` and `GET /api/reports/:name`,
  `GET /api/events` (server-sent events that tail the run log).
- `POST /api/proposals/:findingKey/approve` and `/reject`: require the header
  `x-nightsentinel-token` equal to `NS_API_TOKEN`. If `NS_API_TOKEN` is unset, the two POST routes
  return 403 and say why.
- Bind to loopback only. Reject requests whose `Host` is not `127.0.0.1` or `localhost`
  (DNS-rebinding guard). CORS only for the dashboard dev origin. JSON bodies capped at 16 kB.
  Report names are validated with `safePath`.
- Open the queue read-only for listing: use `queue.refresh()` before each read so another
  process's writes are visible. Confirm in a test that the API process never leases or settles work.
- Health score: document the formula in `docs/ARCHITECTURE.md` (inputs: gate status, open findings
  by severity, failed tasks). Return the inputs with the score so it can be checked.
- When there is no data yet, return empty lists and `null`, not sample data.

## Acceptance

- `test/server.test.ts` starting the server on port 0: each GET returns the documented shape on an
  empty data folder and after a probe run; POST without token 403; wrong `Host` 403; path
  traversal in report name 400; SSE delivers a new log line.
- `npm run check`.
