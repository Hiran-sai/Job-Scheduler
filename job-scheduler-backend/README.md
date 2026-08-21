# Job Scheduler — Backend

Express + Prisma + PostgreSQL backend for the distributed job scheduling platform.
[`api-contract.md`](./api-contract.md) is the single source of truth for the schema, routes and
response envelopes; this service implements it exactly.
[`DESIGN-DECISIONS.md`](./DESIGN-DECISIONS.md) records the trade-offs the contract leaves open.

**Status:** the API (§2–§8), the §1 database schema, and the worker and scheduler processes
(§7, §9, §12) all work end to end. The backend is feature-complete against the contract apart
from §7's worker *write* endpoints (`register`, `heartbeat`, `shutdown`, `internal/claim`), which
the worker process does not need — it writes those rows directly through Prisma.

---

## Requirements

- Node.js >= 18 (developed on 24.x)
- PostgreSQL 14+

## Setup

```bash
npm install
cp .env.example .env       # then fill in DATABASE_URL and JWT_SECRET
npm run prisma:generate
npm run dev
```

`GET http://localhost:4000/api/health` should answer with a success envelope.

`src/config/env.js` runs at import time and throws immediately if `DATABASE_URL`, `JWT_SECRET` or
`PORT` is missing, so a bad `.env` fails at startup rather than mid-request.

### Database URLs

Two connection strings are needed, because `prisma migrate` cannot run through a connection pooler:

- `DATABASE_URL` — pooled; used by the API and worker at runtime.
- `DIRECT_URL` — direct/unpooled; used only by migrations.

On a plain local Postgres both are the same URL. This project currently points at Neon
(`us-east-1`), whose two hostnames differ only by a `-pooler` suffix. Neon's free tier suspends idle
compute, so the first connection after a quiet spell can take a few seconds — `connectDatabase()`
retries three times before giving up rather than crashing the boot.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | API with nodemon reload |
| `npm start` | API, production mode |
| `npm run worker` | Worker process — claims and executes jobs. Run as many as you like |
| `npm run scheduler` | Scheduler process — fires recurring templates. Run exactly ONE |
| `npm test` | Jest + supertest |
| `npm run prisma:generate` | Regenerate the Prisma client |
| `npm run prisma:migrate` | Create/apply a dev migration |

## Layout

```
prisma/          Prisma schema and migrations
src/
  config/        env.js (validated config), logger.js (winston), db.js (Prisma singleton)
  controllers/   HTTP handlers — thin, delegate to services
  routes/        index.js mounts every feature router under /api
  middlewares/   *.middleware.js — auth (JWT), validate (express-validator),
                 rateLimiter (authLimiter + apiLimiter), errorHandler, notFound, requestLogger
  services/      business logic and Prisma access
  validators/    express-validator chains per route
  utils/         apiResponse.js, ApiError.js, asyncHandler.js, pagination.js
  app.js         express app (no listen — importable by tests)
  server.js      process entry: connect db, listen, graceful shutdown
worker/
  worker.js       claim → execute → retry/DLQ loop, heartbeats
  scheduler.js    cron sweep over scheduled_jobs
  workerLogger.js winston logger tagged with role/hostname/pid
tests/           jest + supertest
```

## Conventions

**Response envelope** (api-contract.md §0) — build every response with `src/utils/apiResponse.js`:

```js
success(data, meta)              // { success: true, data, meta? }
error(code, message, details)    // { success: false, error: { code, message, details? } }
```

**Errors** — throw, never hand-roll an error response:

```js
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');

exports.getQueue = asyncHandler(async (req, res) => {
  const queue = await queueService.findById(req.params.id);
  if (!queue) throw ApiError.notFound('Queue not found');
  res.json(success(queue));
});
```

`errorHandler.js` maps the code to its status (400/401/403/404/409/429/500) and logs it. Anything
that is not an `ApiError` becomes a 500 `INTERNAL_ERROR`, with the underlying message withheld from
the client in production.

**Pagination** — `parsePagination(req.query)` → `{ page, limit, skip, take }`, `parseSort` for
`?sort=-createdAt`, `buildMeta(total, page, limit)` for the `meta` block.

**Auth** — `authenticate` verifies the bearer token and sets `req.user = { id, email }` from the
`{ sub, email }` payload. Mount `authLimiter` on `/api/auth/register` and `/api/auth/login` only;
the lenient `apiLimiter` already covers everything under `/api`.

**Logging** — `logger.info('message', { key: value })`. Metadata is structured; never interpolate
values into the message string, and never use `message` as a metadata key (it shadows the log
message). Console output is pretty in development, JSON in production; files land in `logs/`.

**Style** — camelCase, small single-purpose functions, JSDoc on every exported function.

**Transient database errors** — `src/utils/withRetry.js` retries a read twice (100ms, 300ms) when
the connection drops under it: Prisma `P1017`/`P2024`, or `ECONNRESET`/`57P01`. Neon recycles idle
pooled connections, which would otherwise surface as a 500 during the frontend's 5s polling.
Everything else — validation, not-found, unique violations — is rethrown on the first failure.
Applied to the polled read paths only (`GET /api/jobs`, `GET /api/projects/:projectId/queues`,
`GET /api/queues/:id/stats`, `GET /api/workers`); never to writes, since the wrapper cannot know
whether a write landed before the connection dropped.

**Worker visibility** — `GET /api/workers` shows a worker when it serves at least one queue in a
project the caller can see, via `worker_queues`. **Always set `WORKER_QUEUE_IDS` explicitly**: a
worker started without it registers no queue links and is invisible to every dashboard. Each row
carries a computed `heartbeatAgeMs` and `isStale` (no heartbeat for 3 intervals); render worker
health from `isStale`, not from `status`, because a worker killed with SIGKILL never writes
`offline` and its stored status stays `busy` forever.

## Version notes

- **Express 5.** Route-path syntax differs from Express 4 (no bare `*` wildcards, no `:param?`);
  async handler rejections are forwarded natively, but `asyncHandler` is still used everywhere so
  the intent is explicit.
- **Prisma 6, pinned deliberately.** Prisma 7 removes `url = env("DATABASE_URL")` from the schema
  and requires a `prisma.config.ts` plus a driver adapter. Prisma 6 keeps the setup the contract
  assumes, including the `$queryRaw` `FOR UPDATE SKIP LOCKED` claim query in §7.

## Next phases

1. ~~Prisma models mirroring api-contract.md §1, then the first migration.~~ Done — `20260819174553_init`.
2. ~~Auth (§2) and organizations/projects (§3).~~ Done.
3. ~~Queues (§4) and jobs (§5).~~ Done. Next: executions and logs (§6), workers (§7), DLQ (§8).
4. ~~Worker claim loop (§7), retry/DLQ policy (§9), scheduler sweep (§12), dead letter queue (§8).~~ Done.
5. ~~Executions and logs endpoints (§6), read-only worker endpoints (§7).~~ Done.

### Pagination

Every list endpoint returns the §0 `meta` block (`page`, `limit`, `total`, `totalPages`); every
single-resource endpoint omits it. `GET /api/organizations` is paginated too, though §3 does not
mark it as such, so the frontend can treat all lists identically. Default page size is
`PAGINATION_DEFAULT_LIMIT` (20), capped at `PAGINATION_MAX_LIMIT` (100).

Default sorts are index-friendly and newest-first: `/jobs/:id/executions` by `attempt_number` desc
and `/jobs/:id/logs` by `timestamp` desc, both filtered on the indexed `job_id` (§1);
`/queues/:queueId/dlq` by `failed_at` desc.

## Running the system

Three separate processes, all against the same database:

```bash
npm run dev        # API on PORT
npm run worker     # one or more; each claims independently
npm run scheduler  # exactly one
```

**Why the scheduler is its own process:** workers are meant to scale horizontally, but a recurring
template must fire once per slot. Folding the sweep into `worker.js` would fire every template once
per running worker. `SCHEDULER_ENABLED=false` disables it entirely.

The scheduler does two things every 30s: fires `scheduled_jobs` whose `next_run_at` has passed
(inserting a `jobs` row, advancing `next_run_at` via cron-parser, stamping `last_run_at`), and
promotes one-off `scheduled` jobs whose `run_at` has arrived to `queued` — without that second
sweep they would never run, because the §7 claim query only reads `queued` and `retrying`.

**Worker behaviour**

- Polls every `WORKER_POLL_INTERVAL_MS` (2s). Ticks never overlap: a slow tick skips the next
  interval rather than running two claims at once.
- Claims with the §7 `FOR UPDATE SKIP LOCKED` statement through `$queryRaw`, verbatim. Two workers
  polling simultaneously can never take the same row.
- Respects `is_paused` and each queue's `concurrency_limit` (counted across all workers), plus its
  own `WORKER_CONCURRENCY` ceiling.
- `WORKER_QUEUE_IDS` (comma-separated) restricts a worker to specific queues; empty means all.
- Heartbeats every 5s: updates `workers.last_heartbeat_at` and appends to `worker_heartbeats`.
- On SIGINT/SIGTERM: stops claiming, waits up to `WORKER_SHUTDOWN_TIMEOUT_MS` (10s) for in-flight
  jobs, releases anything unfinished back to `queued`, then marks itself `offline`.
- Every log line is tagged `[worker:<short id>]` so concurrent workers stay legible.

### Access rules (chosen where the contract is silent)

| Action | Requires |
|---|---|
| See an organization or its projects | membership in `organization_members` |
| Read one project | project membership, or membership of its organization |
| Update a project | project role `owner` or `admin` |
| Delete a project | project role `owner` (deletion cascades queues and jobs) |
| Read a queue or its stats | same as reading its project |
| Create/modify/delete a queue | a `project_members` row for that project — organization membership is not enough |
| Read jobs (incl. the cross-queue explorer) | same as reading their project; the explorer filters to visible projects |
| Create/retry/cancel/delete a job | a `project_members` row for that project |
| Read a queue's dead letter queue | same as reading its project |
| Requeue from the dead letter queue | a `project_members` row for that project |

An organization or project the caller cannot see answers 404, not 403, so ids cannot be probed.
