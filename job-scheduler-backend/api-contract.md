# Job Scheduling Platform — API Contract (v2)

**Stack:** PostgreSQL + Prisma + Express + Node (backend) / React (frontend, built in Lovable)
**Change from v1:** database switched from MongoDB to PostgreSQL to satisfy the assignment's
explicit relational-schema requirement (PKs, FKs, normalization, cascading). Express/React/Node
are unchanged. This is the single source of truth — backend (Claude Code) implements exactly
this schema and these routes; frontend (Lovable) calls exactly these routes and does not
generate its own backend or database.

---

## 0. Conventions

- **Base URL**: frontend reads `VITE_API_BASE_URL`. Backend exposes everything under `/api`.
- **Auth**: JWT in header `Authorization: Bearer <token>`. Payload: `{ sub: userId, email, iat, exp }`.
- **IDs**: UUID strings everywhere (`id`), generated via `gen_random_uuid()` / Prisma `@default(uuid())`.
- **Timestamps**: ISO 8601 UTC, e.g. `"2026-08-19T10:15:00.000Z"`.
- **JSON columns**: `payload`, `result` stored as Postgres `JSONB`.

### Success envelope
```json
{ "success": true, "data": { }, "meta": { "page": 1, "limit": 20, "total": 57, "totalPages": 3 } }
```
`meta` only on paginated list endpoints.

### Error envelope
```json
{
  "success": false,
  "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [ { "field": "email", "message": "..." } ] }
}
```
`code` ∈ `VALIDATION_ERROR | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | CONFLICT | RATE_LIMITED | INTERNAL_ERROR`
→ HTTP 400 / 401 / 403 / 404 / 409 / 429 / 500 respectively.

### Pagination / filtering
`?page=1&limit=20&sort=-createdAt&status=failed&type=recurring&from=<ISO>&to=<ISO>`

### Polling intervals (frontend)
- List/dashboard views (queues, job explorer, workers, stats): every **5000ms**.
- Single job detail page, only while status is `claimed` or `running`: every **2000ms**. Stop on terminal status.

---

## 1. Relational schema

All tables have `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` and `created_at TIMESTAMPTZ DEFAULT now()`
unless noted. FK columns are named `<table>_id`.

```
organizations
  id, name, created_at

users
  id, name, email UNIQUE, password_hash, created_at

organization_members            -- many-to-many: users <-> organizations
  id, organization_id FK->organizations.id, user_id FK->users.id, role, created_at
  UNIQUE(organization_id, user_id)

projects
  id, organization_id FK->organizations.id, name, description, created_at, updated_at

project_members                 -- many-to-many: users <-> projects, RBAC
  id, project_id FK->projects.id, user_id FK->users.id, role ('owner'|'admin'|'member'), created_at
  UNIQUE(project_id, user_id)

queues
  id, project_id FK->projects.id, name, priority INT, concurrency_limit INT,
  is_paused BOOLEAN DEFAULT false, created_at, updated_at

retry_policies                  -- one-to-one with queues (separated: avoids repeating group, own lifecycle)
  id, queue_id FK->queues.id UNIQUE, strategy ('fixed'|'linear'|'exponential'),
  max_retries INT, base_delay_ms INT, max_delay_ms INT

batches
  id, queue_id FK->queues.id, name, created_at

scheduled_jobs                  -- recurring/cron TEMPLATES, separate from job instances
  id, queue_id FK->queues.id, cron_expression, timezone, payload_template JSONB,
  is_active BOOLEAN DEFAULT true, next_run_at TIMESTAMPTZ, last_run_at TIMESTAMPTZ, created_at

jobs                            -- actual executable instances (immediate/delayed/scheduled/batch/recurring-instance)
  id, queue_id FK->queues.id, scheduled_job_id FK->scheduled_jobs.id NULL, batch_id FK->batches.id NULL,
  type ('immediate'|'delayed'|'scheduled'|'recurring'|'batch'),
  status ('queued'|'scheduled'|'claimed'|'running'|'completed'|'failed'|'retrying'|'dead_letter'|'cancelled'),
  payload JSONB, priority INT, run_at TIMESTAMPTZ,
  attempts INT DEFAULT 0, max_retries INT,
  current_worker_id FK->workers.id NULL,
  claimed_at, started_at, completed_at,
  result JSONB, last_error TEXT,
  created_at, updated_at

job_executions                  -- one row per attempt
  id, job_id FK->jobs.id, worker_id FK->workers.id, attempt_number INT,
  status ('running'|'completed'|'failed'), started_at, finished_at,
  duration_ms INT, error TEXT, result JSONB

job_logs
  id, job_id FK->jobs.id, execution_id FK->job_executions.id NULL,
  level ('info'|'warn'|'error'), message TEXT, timestamp TIMESTAMPTZ DEFAULT now()

workers
  id, hostname, pid INT, status ('idle'|'busy'|'offline'),
  current_job_id FK->jobs.id NULL, started_at, last_heartbeat_at

worker_queues                   -- many-to-many: workers <-> queues
  id, worker_id FK->workers.id, queue_id FK->queues.id
  UNIQUE(worker_id, queue_id)

worker_heartbeats                -- history log, separate from workers.last_heartbeat_at (denormalized cache for fast reads)
  id, worker_id FK->workers.id, timestamp, cpu_load FLOAT, memory_mb INT

dead_letter_queue
  id, job_id FK->jobs.id, queue_id FK->queues.id, reason, attempts_made INT,
  last_error TEXT, failed_at TIMESTAMPTZ DEFAULT now()
```

### Normalization & cascading — for your Design Decisions doc
- Schema is in **3NF**: `retry_policies` split out from `queues` to avoid a repeating-group of
  strategy fields per queue and to let retry config evolve independently. `scheduled_jobs` split
  from `jobs` so a recurring definition (template) is not conflated with its individual run
  instances — each cron firing inserts a new `jobs` row referencing `scheduled_job_id`.
- **Many-to-many** relationships (`users`↔`organizations`, `users`↔`projects`, `workers`↔`queues`)
  use junction tables rather than array columns, preserving normal form and letting you add
  per-relationship metadata (e.g. `role`) later without a migration.
- `worker_heartbeats` is intentionally denormalized against `workers.last_heartbeat_at`: the
  heartbeat table is an append-only audit log (useful for a "worker health over time" chart),
  while `last_heartbeat_at` on `workers` is a cached latest value so the dashboard's frequent
  polling doesn't need to aggregate the log table on every 5s tick — a deliberate
  normalization-vs-read-performance trade-off, worth stating explicitly.
- **Cascading**: `projects → queues → jobs → job_executions/job_logs` cascade on delete
  (`ON DELETE CASCADE`), since orphaned queues/jobs are meaningless. `organizations → projects`
  uses `ON DELETE RESTRICT` — deleting an org with active projects should be a deliberate,
  blocked action, not implicit. `workers.current_job_id` and `jobs.current_worker_id` use
  `ON DELETE SET NULL` — deleting a worker record must not delete job execution history.
- **Indexes**: composite `(queue_id, status, run_at)` on `jobs` for the claim query;
  `(status, run_at)` for the scheduler sweep; `(job_id)` on `job_executions` and `job_logs`;
  `(next_run_at)` on `scheduled_jobs`; `(last_heartbeat_at)` on `workers` for the offline-sweep job.

---

## 2. Auth

### POST /api/auth/register — `{ name, email, password }` → 201 `{ user, token }`
### POST /api/auth/login — `{ email, password }` → 200 `{ user, token }`
### GET /api/auth/me — auth required → `{ user }` (never return `password_hash`)

---

## 3. Organizations & Projects

### POST /api/organizations — `{ name }`
### GET /api/organizations — orgs the user belongs to
### POST /api/organizations/:orgId/projects — `{ name, description? }`
### GET /api/organizations/:orgId/projects — paginated
### GET /api/projects/:id
### PATCH /api/projects/:id
### DELETE /api/projects/:id — cascades per schema above

---

## 4. Queues

### POST /api/projects/:projectId/queues
```json
{
  "name": "string", "priority": 5, "concurrencyLimit": 10,
  "retryPolicy": { "strategy": "exponential", "maxRetries": 5, "baseDelayMs": 1000, "maxDelayMs": 60000 }
}
```
### GET /api/projects/:projectId/queues — paginated, includes stats summary
### GET /api/queues/:id
### PATCH /api/queues/:id — name/priority/concurrencyLimit/retryPolicy
### POST /api/queues/:id/pause · POST /api/queues/:id/resume
### DELETE /api/queues/:id — cascades

### GET /api/queues/:id/stats
```json
{
  "queueId": "...", "isPaused": false,
  "counts": { "queued": 12, "scheduled": 3, "running": 4, "completed": 512, "failed": 8, "dead_letter": 2 },
  "throughput": { "last1h": 143, "last24h": 2110 },
  "avgDurationMs": 842, "activeWorkers": 3
}
```

---

## 5. Jobs

`type` ∈ `immediate | delayed | scheduled | recurring | batch`
`status` ∈ `queued | scheduled | claimed | running | completed | failed | retrying | dead_letter | cancelled`

### POST /api/queues/:queueId/jobs
```json
// immediate
{ "type": "immediate", "payload": {}, "priority": 5 }
// delayed
{ "type": "delayed", "payload": {}, "delayMs": 30000 }
// scheduled
{ "type": "scheduled", "payload": {}, "runAt": "2026-08-20T09:00:00.000Z" }
// recurring — creates a scheduled_jobs row (template), not a jobs row directly
{ "type": "recurring", "payload": {}, "cronExpression": "0 * * * *", "timezone": "Asia/Kolkata" }
// batch — creates/joins a batches row
{ "type": "batch", "payload": {}, "batchId": "batch-uuid" }
```
### GET /api/queues/:queueId/jobs — filter `status`, `type`, `from`, `to`, paginated
### GET /api/jobs — cross-queue explorer: `?projectId=&status=&type=&queueId=`
### GET /api/jobs/:id — job + latest execution summary
### POST /api/jobs/:id/retry — requeue a `failed`/`dead_letter` job
### POST /api/jobs/:id/cancel — only while `queued`/`scheduled`
### DELETE /api/jobs/:id

---

## 6. Job Executions & Logs

### GET /api/jobs/:id/executions — retry history, one row per attempt
### GET /api/jobs/:id/logs — `?executionId=&level=`

---

## 7. Workers

### POST /api/workers/register — `{ hostname, pid, queueIds: [] }` → `{ workerId, workerToken }`
### POST /api/workers/:id/heartbeat — `{ status, currentJobId, cpuLoad, memoryMb }`

### POST /api/internal/claim  ← **atomic claiming**
Request: `{ workerId, queueIds: [] }`
```sql
UPDATE jobs
SET status = 'claimed', current_worker_id = $1, claimed_at = now(), attempts = attempts + 1
WHERE id = (
  SELECT id FROM jobs
  WHERE queue_id = ANY($2::uuid[])
    AND status IN ('queued', 'retrying')
    AND run_at <= now()
  ORDER BY priority DESC, run_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING *;
```
`FOR UPDATE SKIP LOCKED` guarantees two workers polling concurrently can never claim the same row —
this is the concurrency-safety proof point for the design doc. Run via Prisma `$queryRaw` (parameterized,
not `$queryRawUnsafe`) since the query builder can't express `SKIP LOCKED` directly. Before claiming,
also check the queue's `concurrency_limit` against a count of currently `running`/`claimed` jobs for that queue.

### POST /api/workers/:id/shutdown — graceful deregister; releases any claimed-not-started job back to `queued`
### GET /api/workers — paginated · GET /api/workers/:id

---

## 8. Dead Letter Queue

### GET /api/queues/:queueId/dlq — paginated
### POST /api/dlq/:jobId/requeue — resets job to `queued`, `attempts = 0`, logs the manual action

---

## 9. Retry strategy (backend logic)

Given `attempts` (1-indexed) and the queue's `retry_policies` row:
- `fixed`: `delay = baseDelayMs`
- `linear`: `delay = baseDelayMs * attempts`
- `exponential`: `delay = min(baseDelayMs * 2^(attempts-1), maxDelayMs)`

Next `run_at = now() + delay`; status → `retrying` until due, then eligible for claim again.
After `attempts > max_retries`: status → `dead_letter`, insert a `dead_letter_queue` row.

---

## 10. HTTP status summary

| Situation | Status |
|---|---|
| Success (GET/PATCH) | 200 |
| Created | 201 |
| Validation error | 400 |
| Missing/invalid token | 401 |
| Authenticated, not allowed | 403 |
| Not found | 404 |
| Conflict | 409 |
| Rate limited | 429 |
| Unhandled error | 500 |

---

## 11. What Lovable should NOT do
- Do not create Supabase tables, its own auth, or its own database.
- Do not invent endpoints not listed here — flag it back instead.

## 12. What Claude Code should implement exactly
- Envelope + pagination + centralized error middleware as specified.
- Prisma schema mirroring §1 exactly, with the indexes and `onDelete` behaviors listed.
- The claim query in §7 via `$queryRaw`, never via Prisma's ORM query builder.
- Scheduler process (can live in `worker.js` or a separate `scheduler.js`): sweeps
  `scheduled_jobs` where `next_run_at <= now()`, inserts a `jobs` row, advances `next_run_at`
  using `cron-parser`.
