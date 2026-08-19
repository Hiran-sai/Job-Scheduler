# Job Scheduler — Backend

Express + Prisma + PostgreSQL backend for the distributed job scheduling platform.
[`api-contract.md`](./api-contract.md) is the single source of truth for the schema, routes and
response envelopes; this service implements it exactly.

**Status:** jobs phase. Configuration, logging, the error/response contract, the §1 database
schema (migrated), and the auth/organization/project/queue/job modules (§2–§5) are in place.
Workers, executions/logs and the DLQ are next.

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
| `npm run worker` | Worker process — claims and executes jobs |
| `npm run scheduler` | Scheduler process — materializes recurring templates into jobs |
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
4. Worker claim loop (§7) and retry/DLQ policy (§9); scheduler sweep (§12).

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

An organization or project the caller cannot see answers 404, not 403, so ids cannot be probed.
