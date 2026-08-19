'use strict';

/**
 * Worker process — api-contract.md §7 and §9.
 *
 * Runs standalone (`npm run worker`), separately from the API, and talks to the
 * same Postgres through the shared Prisma client in `src/config/db.js`.
 *
 * Each poll tick:
 *   1. resolve the queues this worker listens to (all, or `WORKER_QUEUE_IDS`),
 *   2. skip paused queues, and queues already at `concurrency_limit`,
 *   3. claim with the §7 `FOR UPDATE SKIP LOCKED` statement, run verbatim
 *      through `$queryRaw` — the ORM cannot express SKIP LOCKED,
 *   4. execute claimed jobs concurrently, tracking them so shutdown can wait.
 *
 * Run several at once: every log line is tagged `[worker:<short id>]`, and the
 * claim query guarantees no two of them ever take the same row.
 */

const os = require('os');

const env = require('../src/config/env');
const prisma = require('../src/config/db');
const { disconnectDatabase } = require('../src/config/db');
const { createWorkerLogger } = require('./workerLogger');
const { planNextAttempt, FALLBACK_POLICY } = require('./retryStrategy');

/** Simulated work duration when a payload does not specify one. */
const SIMULATED_MIN_MS = 500;
const SIMULATED_MAX_MS = 3000;

/** Statuses that occupy a queue's concurrency budget. */
const IN_FLIGHT_STATUSES = ['claimed', 'running'];

/** Jobs currently executing here, keyed by job id so shutdown can release them. */
const inFlight = new Map();

/** Flips to false on SIGINT/SIGTERM: no new claims, finish what is running. */
let accepting = true;

/** Timers to clear on shutdown. */
const timers = [];

/**
 * The poll tick currently running, if any. Shutdown waits for it: a claim
 * issued microseconds before SIGINT resolves *after* `accepting` flips, and
 * without this the worker would exit believing it held nothing.
 */
let activePollTick = null;

/** This worker's `workers` row id, assigned during registration. */
let workerId = null;

/** Logger; replaced after registration with one tagged by worker id. */
let logger = createWorkerLogger('worker');

/**
 * Pauses execution.
 *
 * @param {number} ms - Milliseconds to wait.
 * @returns {Promise<void>} Resolves after the delay.
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Registers this process in the `workers` table and links it to its queues.
 *
 * @returns {Promise<void>} Resolves once the row exists.
 */
async function registerWorker() {
  const worker = await prisma.worker.create({
    data: { hostname: os.hostname(), pid: process.pid, status: 'idle' },
    select: { id: true }
  });

  workerId = worker.id;
  logger = createWorkerLogger(`worker:${workerId.slice(0, 8)}`, { workerId });

  const queueIds = await resolveQueueIds();
  if (queueIds.length > 0) {
    await prisma.workerQueue.createMany({
      data: queueIds.map((queueId) => ({ workerId, queueId })),
      skipDuplicates: true
    });
  }

  logger.info('worker registered', {
    hostname: os.hostname(),
    pid: process.pid,
    queues: queueIds.length,
    concurrency: env.worker.concurrency
  });
}

/**
 * Resolves which queue ids this worker serves.
 *
 * @returns {Promise<string[]>} Configured subset, or every queue id.
 */
async function resolveQueueIds() {
  if (env.worker.queueIds.length > 0) {
    return env.worker.queueIds;
  }

  const queues = await prisma.queue.findMany({ select: { id: true } });
  return queues.map((queue) => queue.id);
}

/**
 * Loads the claimable queues for this tick, with the numbers needed to respect
 * `concurrency_limit`.
 *
 * @returns {Promise<object[]>} Queues that are not paused, highest priority first.
 */
async function loadEligibleQueues() {
  const where = { isPaused: false };
  if (env.worker.queueIds.length > 0) {
    where.id = { in: env.worker.queueIds };
  }

  return prisma.queue.findMany({
    where,
    select: { id: true, name: true, concurrencyLimit: true },
    orderBy: { priority: 'desc' }
  });
}

/**
 * The atomic claim from api-contract.md §7, run exactly as written there.
 *
 * `FOR UPDATE SKIP LOCKED` is why two workers polling at the same moment can
 * never take the same row: the second one steps over the locked row rather than
 * blocking on it. Prisma's query builder cannot express this, so the statement
 * is issued through `$queryRaw` — parameterized, never `$queryRawUnsafe`.
 *
 * @param {string[]} queueIds - Queues to claim from.
 * @returns {Promise<object|null>} The claimed job row (snake_case), or null.
 */
async function claimNextJob(queueIds) {
  const rows = await prisma.$queryRaw`
    UPDATE jobs
    SET status = 'claimed', current_worker_id = ${workerId}::uuid, claimed_at = now(), attempts = attempts + 1
    WHERE id = (
      SELECT id FROM jobs
      WHERE queue_id = ANY(${queueIds}::uuid[])
        AND status IN ('queued', 'retrying')
        AND run_at <= now()
      ORDER BY priority DESC, run_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`;

  return rows[0] ?? null;
}

/**
 * Writes a `job_logs` row.
 *
 * @param {string} jobId - Job the line belongs to.
 * @param {string} level - `info`, `warn` or `error`.
 * @param {string} message - Human-readable message.
 * @param {string|null} [executionId=null] - Execution the line belongs to.
 * @returns {Promise<void>} Resolves once written.
 */
async function writeJobLog(jobId, level, message, executionId = null) {
  await prisma.jobLog.create({ data: { jobId, executionId, level, message } });
}

/**
 * Simulates the actual work. `payload.durationMs` controls how long it takes;
 * `payload.shouldFail` makes it throw, so failure paths can be demonstrated.
 *
 * @param {object} payload - The job payload.
 * @returns {Promise<object>} A result object stored on the job.
 * @throws {Error} When `payload.shouldFail` is true.
 */
async function runSimulatedWork(payload = {}) {
  const durationMs =
    typeof payload.durationMs === 'number'
      ? payload.durationMs
      : Math.floor(SIMULATED_MIN_MS + Math.random() * (SIMULATED_MAX_MS - SIMULATED_MIN_MS));

  await delay(durationMs);

  if (payload.shouldFail) {
    throw new Error(payload.failureMessage || 'Simulated failure (payload.shouldFail)');
  }

  return { simulated: true, durationMs, finishedAt: new Date().toISOString() };
}

/**
 * Records a successful run: execution row, job row, log line.
 *
 * @param {object} job - The claimed job (snake_case from the claim query).
 * @param {string} executionId - The execution row for this attempt.
 * @param {object} result - Value to store on the job.
 * @param {number} durationMs - How long the work took.
 * @returns {Promise<void>} Resolves once written.
 */
async function recordSuccess(job, executionId, result, durationMs) {
  await prisma.$transaction([
    prisma.jobExecution.update({
      where: { id: executionId },
      data: { status: 'completed', finishedAt: new Date(), durationMs, result }
    }),
    prisma.job.update({
      where: { id: job.id },
      data: { status: 'completed', completedAt: new Date(), result, currentWorkerId: null, lastError: null }
    }),
    prisma.jobLog.create({
      data: { jobId: job.id, executionId, level: 'info', message: `Completed in ${durationMs}ms` }
    })
  ]);
}

/**
 * Records a failed run and applies the §9 retry policy: either schedule another
 * attempt, or dead-letter the job and record why.
 *
 * @param {object} job - The claimed job (snake_case from the claim query).
 * @param {string} executionId - The execution row for this attempt.
 * @param {Error} error - What went wrong.
 * @param {number} durationMs - How long the attempt took.
 * @returns {Promise<{deadLetter: boolean, nextRunAt: Date|null}>} What was decided.
 */
async function recordFailure(job, executionId, error, durationMs) {
  const policy =
    (await prisma.retryPolicy.findUnique({
      where: { queueId: job.queue_id },
      select: { strategy: true, maxRetries: true, baseDelayMs: true, maxDelayMs: true }
    })) ?? FALLBACK_POLICY;

  const plan = planNextAttempt(job.attempts, job.max_retries, policy);

  const writes = [
    prisma.jobExecution.update({
      where: { id: executionId },
      data: { status: 'failed', finishedAt: new Date(), durationMs, error: error.message }
    })
  ];

  if (plan.deadLetter) {
    writes.push(
      prisma.job.update({
        where: { id: job.id },
        data: { status: 'dead_letter', lastError: error.message, currentWorkerId: null }
      }),
      prisma.deadLetterQueue.create({
        data: {
          jobId: job.id,
          queueId: job.queue_id,
          reason: `Exceeded max_retries (${job.max_retries})`,
          attemptsMade: job.attempts,
          lastError: error.message
        }
      }),
      prisma.jobLog.create({
        data: {
          jobId: job.id,
          executionId,
          level: 'error',
          message: `Failed after ${job.attempts} attempt(s), moved to dead letter queue: ${error.message}`
        }
      })
    );
  } else {
    writes.push(
      prisma.job.update({
        where: { id: job.id },
        data: { status: 'retrying', runAt: plan.nextRunAt, lastError: error.message, currentWorkerId: null }
      }),
      prisma.jobLog.create({
        data: {
          jobId: job.id,
          executionId,
          level: 'error',
          message: `Attempt ${job.attempts} failed (${error.message}); retrying in ${plan.delayMs}ms`
        }
      })
    );
  }

  await prisma.$transaction(writes);
  return plan;
}

/**
 * Runs one claimed job end to end: execution row, work, outcome, logs.
 *
 * @param {object} job - The claimed job (snake_case from the claim query).
 * @returns {Promise<void>} Resolves when the job reaches a terminal state.
 */
async function executeJob(job) {
  const startedAt = Date.now();

  await writeJobLog(job.id, 'info', `Claimed by worker ${workerId}`);
  logger.info('claimed job', { jobId: job.id, queueId: job.queue_id, attempt: job.attempts, priority: job.priority });

  const execution = await prisma.jobExecution.create({
    data: { jobId: job.id, workerId, attemptNumber: job.attempts, status: 'running' },
    select: { id: true }
  });

  await prisma.job.update({ where: { id: job.id }, data: { status: 'running', startedAt: new Date() } });
  await writeJobLog(job.id, 'info', `Started attempt ${job.attempts}`, execution.id);
  logger.info('started job', { jobId: job.id, attempt: job.attempts, executionId: execution.id });

  try {
    const result = await runSimulatedWork(job.payload);
    const durationMs = Date.now() - startedAt;

    await recordSuccess(job, execution.id, result, durationMs);
    logger.info('completed job', { jobId: job.id, attempt: job.attempts, durationMs });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const plan = await recordFailure(job, execution.id, err, durationMs);

    logger.error('job failed', {
      jobId: job.id,
      attempt: job.attempts,
      maxRetries: job.max_retries,
      durationMs,
      outcome: plan.deadLetter ? 'dead_letter' : 'retrying',
      retryInMs: plan.delayMs,
      error: err.message
    });
  }
}

/**
 * Starts a job without awaiting it, so the tick can claim more work while it
 * runs. The job is tracked until it settles.
 *
 * @param {object} job - The claimed job.
 * @returns {void}
 */
function startJob(job) {
  const promise = executeJob(job)
    .catch((err) => logger.error('job execution crashed', { jobId: job.id, error: err.message }))
    .finally(() => inFlight.delete(job.id));

  inFlight.set(job.id, promise);
}

/**
 * One poll tick: claims and starts as much work as the limits allow.
 *
 * @returns {Promise<void>} Resolves when the tick has finished claiming.
 */
async function pollOnce() {
  if (!accepting || inFlight.size >= env.worker.concurrency) {
    return;
  }

  const queues = await loadEligibleQueues();

  for (const queue of queues) {
    if (!accepting || inFlight.size >= env.worker.concurrency) {
      return;
    }

    // Queue-level limit counts work held by every worker, not just this one.
    const busy = await prisma.job.count({
      where: { queueId: queue.id, status: { in: IN_FLIGHT_STATUSES } }
    });

    let capacity = Math.min(queue.concurrencyLimit - busy, env.worker.concurrency - inFlight.size);

    while (capacity > 0 && accepting) {
      const job = await claimNextJob([queue.id]);
      if (!job) {
        break;
      }

      // Shutdown may have begun while the claim was in flight. Starting the job
      // now would strand it as `claimed` when the process exits, so hand it back.
      if (!accepting) {
        await releaseJobs([job.id]);
        return;
      }

      startJob(job);
      capacity -= 1;
    }
  }
}

/**
 * Heartbeat tick: refreshes the cached `last_heartbeat_at` on `workers` and
 * appends a row to the `worker_heartbeats` history table (§1).
 *
 * @returns {Promise<void>} Resolves once written.
 */
async function sendHeartbeat() {
  const status = inFlight.size > 0 ? 'busy' : 'idle';
  const memoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  const cpuLoad = os.loadavg()[0];

  await prisma.$transaction([
    prisma.worker.update({
      where: { id: workerId },
      data: { status, lastHeartbeatAt: new Date() }
    }),
    prisma.workerHeartbeat.create({ data: { workerId, cpuLoad, memoryMb } })
  ]);

  logger.debug('heartbeat', { status, inFlight: inFlight.size, memoryMb });
}

/**
 * Runs a tick without ever throwing, so one failure cannot kill the interval.
 *
 * @param {string} name - Tick name, for the log line.
 * @param {() => Promise<void>} tick - The tick to run.
 * @returns {Promise<void>} Always resolves.
 */
async function safeTick(name, tick) {
  try {
    await tick();
  } catch (err) {
    logger.error(`${name} tick failed`, { error: err.message, stack: err.stack });
  }
}

/**
 * Releases jobs still running at the shutdown deadline back to `queued`, so
 * they are picked up again instead of being stranded as `claimed`.
 *
 * @param {string[]} jobIds - Jobs that did not finish in time.
 * @returns {Promise<void>} Resolves once released.
 */
async function releaseJobs(jobIds) {
  if (jobIds.length === 0) {
    return;
  }

  await prisma.job.updateMany({
    where: { id: { in: jobIds } },
    data: { status: 'queued', currentWorkerId: null, claimedAt: null, startedAt: null }
  });

  await prisma.jobLog.createMany({
    data: jobIds.map((jobId) => ({
      jobId,
      level: 'warn',
      message: `Released back to queue: worker ${workerId} shut down before the job finished`
    }))
  });

  logger.warn('released unfinished jobs', { jobIds, count: jobIds.length });
}

/**
 * Stops claiming, waits for in-flight work (bounded), releases whatever did not
 * finish, marks this worker `offline` and closes the pool.
 *
 * @param {string} reason - Signal that triggered the shutdown.
 * @returns {Promise<void>} Resolves once the process is ready to exit.
 */
async function shutdown(reason) {
  accepting = false;
  timers.forEach(clearInterval);

  logger.info('shutdown requested', { reason, inFlight: inFlight.size, graceMs: env.worker.shutdownTimeoutMs });

  // Let any claim that was already in flight finish landing, so `inFlight`
  // reflects everything this worker actually holds before we decide.
  if (activePollTick) {
    await activePollTick;
  }

  if (inFlight.size > 0) {
    const finished = Promise.allSettled([...inFlight.values()]).then(() => 'finished');
    const timedOut = delay(env.worker.shutdownTimeoutMs).then(() => 'timeout');

    if ((await Promise.race([finished, timedOut])) === 'timeout') {
      await releaseJobs([...inFlight.keys()]);
    } else {
      logger.info('all in-flight jobs finished');
    }
  }

  if (workerId) {
    await prisma.worker.update({
      where: { id: workerId },
      data: { status: 'offline', currentJobId: null, lastHeartbeatAt: new Date() }
    });
  }

  logger.info('worker offline', { reason });
  await disconnectDatabase();
}

/**
 * Boots the worker process.
 *
 * @returns {Promise<void>} Resolves once the timers are armed.
 */
async function start() {
  await registerWorker();

  timers.push(
    setInterval(() => {
      // Skip rather than overlap: a tick can outlast the interval (each claim is
      // a network round trip), and two concurrent ticks would leave a claim
      // running that shutdown is not waiting on.
      if (activePollTick) {
        logger.debug('poll tick still running, skipping this interval');
        return;
      }

      activePollTick = safeTick('poll', pollOnce).finally(() => {
        activePollTick = null;
      });
    }, env.worker.pollIntervalMs)
  );
  timers.push(setInterval(() => safeTick('heartbeat', sendHeartbeat), env.worker.heartbeatIntervalMs));

  ['SIGINT', 'SIGTERM'].forEach((signal) => {
    process.once(signal, () => {
      shutdown(signal)
        .then(() => process.exit(0))
        .catch((err) => {
          logger.error('graceful shutdown failed', { error: err.message });
          process.exit(1);
        });
    });
  });

  logger.info('worker polling', {
    pollIntervalMs: env.worker.pollIntervalMs,
    heartbeatIntervalMs: env.worker.heartbeatIntervalMs
  });
}

start().catch((err) => {
  logger.error('failed to start worker', { error: err.message, stack: err.stack });
  process.exit(1);
});

module.exports = { claimNextJob, runSimulatedWork, pollOnce };
