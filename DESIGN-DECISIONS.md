# Design Decisions

Decisions taken while implementing [api-contract.md](./api-contract.md), and the trade-offs behind
them. Schema-level normalization rationale lives in §1 of the contract; this document covers the
runtime and API choices the contract leaves open.

---

## Concurrency

**Job claiming uses raw SQL, not the ORM.** `worker/worker.js` issues the §7 statement verbatim
through `prisma.$queryRaw` (parameterized, never `$queryRawUnsafe`), because Prisma's query builder
cannot express `FOR UPDATE SKIP LOCKED`. This is the concurrency-safety guarantee of the whole
system: two workers polling the same queue in the same millisecond can never claim the same row —
the loser of the race skips the locked row rather than blocking on it. Verified with two workers
and 20 concurrent jobs: 20 executions, zero duplicated `job_id + attempt_number` pairs, a 10/10
split between workers.

**Queue `concurrency_limit` is counted across all workers, not per worker.** Each poll tick counts
`claimed` + `running` jobs for the queue before claiming, so adding workers never exceeds the
queue's declared ceiling. Each worker additionally caps itself with `WORKER_CONCURRENCY`.

**Poll ticks never overlap.** A tick can outlast the poll interval (every claim is a network round
trip to a hosted database), so `setInterval` would otherwise start a second tick while the first
still holds an unfinished claim. A tick already in progress causes the next interval to be skipped.

**Graceful shutdown waits for the in-flight claim, not just in-flight jobs.** A claim issued
microseconds before `SIGINT` resolves *after* the shutdown flag flips; without waiting for the
active tick the worker would exit believing it held nothing, stranding a job as `claimed` forever.
A claim that lands after shutdown has begun is released immediately instead of started, and any job
still running at the grace deadline (`WORKER_SHUTDOWN_TIMEOUT_MS`, 10s) is reset to `queued` rather
than left orphaned.

---

## Process topology

**The scheduler is its own process, not part of the worker.** Workers are meant to scale
horizontally, but a recurring template must fire exactly once per slot — folding the sweep into
`worker.js` would fire every template once per running worker. Run one `npm run scheduler`
alongside any number of `npm run worker`.

**The scheduler also promotes due one-off `scheduled` jobs to `queued`.** The contract describes
the sweep only in terms of `scheduled_jobs` templates, but the §7 claim query reads only `queued`
and `retrying`, so a §5 `scheduled` job would otherwise sit at its `run_at` forever. This second
sweep closes that gap.

**Workers talk to Postgres directly instead of through §7's write endpoints.** `register`,
`heartbeat`, `shutdown` and `internal/claim` are not implemented as HTTP routes: workers in this
deployment already hold database credentials, so an HTTP hop would add a failure mode and a
serialization round trip without removing any dependency. Those endpoints only earn their keep when
workers run on hosts that must not have database access.

---

## Worker visibility

**Worker visibility is project-scoped by design; workers must declare their queues explicitly or
they are invisible.** `GET /api/workers` shows a worker only when it serves at least one queue in a
project the caller can see, resolved through `worker_queues` — a worker with database access to
every project's jobs showing up on every project's dashboard is a worse design smell than an
occasional invisible worker. The cost is that a worker started without `WORKER_QUEUE_IDS` registers
no queue links and appears to nobody, so that variable is always set explicitly rather than relying
on the empty-means-all-queues default.

**`isStale` is computed at read time, never stored.** Staleness is the age of `last_heartbeat_at`
against the heartbeat interval, evaluated on each read. Storing it would require either a
background job rewriting rows purely to record the passage of time, or trusting a status column
that a `SIGKILL`ed worker never got the chance to update — which is exactly the failure the flag
exists to catch. A worker killed outright keeps `status: "busy"` in the database; only
`isStale` reveals that nobody is home, so dashboards must render worker health from `isStale`
rather than from `status`.

---

## API surface

**Authorization is enforced in the service layer, not in routers or validators.** Every write path
calls `assertProjectMembership`, so the rule holds no matter which route reaches the service.
Writes require a `project_members` row; reads also accept membership of the owning organization.

**Invisible resources answer 404, not 403.** An organization, project, queue, job or worker the
caller cannot see is indistinguishable from one that does not exist, so ids cannot be probed for
existence. 403 is reserved for the case where the caller can already see the resource (through
organization membership) but lacks the project membership a write requires.

**`password_hash` is stripped in the service layer.** Every user query selects an explicit field
list; the one query that must read the hash (login) destructures it away before returning, so no
controller can leak it even by mistake. Login also compares against a dummy hash when the email is
unknown, so response timing does not reveal which addresses are registered.

**Every list endpoint returns the `meta` block**, including `GET /api/organizations`, which §3 does
not mark as paginated. Uniformity is worth more to the frontend than fidelity to that omission.

**Transient connection errors are retried on reads only.** `withRetry` retries twice (100ms, 300ms)
on `P1017`/`P2024`/`ECONNRESET`/`57P01`, because hosted Postgres recycles idle pooled connections
and the dashboard polls every 5s. It is never applied to writes: the wrapper cannot know whether a
write committed before the connection dropped, so retrying could double-apply it. Validation,
not-found and unique-violation errors are rethrown on the first failure.

---

## Behaviour the contract leaves open

| Decision | Reasoning |
|---|---|
| `linear` and `fixed` backoff are not capped by `max_delay_ms` | §9 applies the cap only to `exponential`; implemented literally. Worth revisiting, since `linear` grows unbounded with a large `max_retries`. |
| Enqueuing into a paused queue returns 409 | Accepting jobs into a paused queue silently accumulates invisible work. |
| `DELETE /api/jobs/:id` refuses while `claimed`/`running` | Deleting a row mid-execution makes the worker's completion write fail against a missing FK. |
| `POST /api/jobs/:id/retry` deletes the `dead_letter_queue` row | A job running again should not still appear in the DLQ listing; the `job_logs` entry preserves the audit trail. |
| `avg_duration_ms` is `null`, not `0`, with no completed executions | An average over zero samples is undefined; `0` would render as "0 ms" on a dashboard. |
| Stats `counts` returns all nine statuses, zero-filled | A missing key would force the frontend into `counts.retrying ?? 0` everywhere. |
| Duplicate queue names in a project return 409 from the service | §1 declares no unique constraint on `(project_id, name)`; a small race window remains under simultaneous creates, closable with `@@unique` and a migration. |
| Queues created without a `retryPolicy` get an exponential default | §9 requires every queue to have a policy, so a policy-less queue must not be creatable. |
| Recurring templates on a paused queue are skipped without advancing `next_run_at` | The slot fires when the queue resumes rather than being silently lost. |

---

## Dependencies

**Prisma is pinned to v6.** Prisma 7 removes `url = env("DATABASE_URL")` from the schema and
requires a `prisma.config.ts` plus a driver adapter. v6 keeps the setup the contract assumes,
including the `$queryRaw` claim query.

**Express 5.** Async handler rejections are forwarded natively, but `asyncHandler` still wraps every
route so the intent is explicit and independent of the Express major version. Route paths avoid
bare `*` wildcards and `:param?`, which v5 no longer accepts.
