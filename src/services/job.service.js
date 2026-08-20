'use strict';

/**
 * Job business logic — api-contract.md §5.
 *
 * One creation endpoint serves five job types; the branching lives in
 * `JOB_TYPE_HANDLERS` below so each type's rules sit in one readable place:
 *
 *   immediate  run_at = now(),               status = queued
 *   delayed    run_at = now() + delayMs,     status = queued
 *   scheduled  run_at = runAt,               status = scheduled
 *   recurring  no jobs row at all — a scheduled_jobs template with next_run_at
 *   batch      batches row created or reused, then a queued job referencing it
 *
 * Authorization mirrors the queue module: writes need a `project_members` row,
 * reads accept organization membership as well.
 */

const { CronExpressionParser } = require('cron-parser');
const { JobStatus, JobType } = require('@prisma/client');
const prisma = require('../config/db');
const ApiError = require('../utils/ApiError');
const withRetry = require('../utils/withRetry');
const projectService = require('./project.service');

/** Statuses a job may be cancelled from (§5). */
const CANCELLABLE_STATUSES = [JobStatus.queued, JobStatus.scheduled];

/** Statuses a job may be retried from (§5). */
const RETRYABLE_STATUSES = [JobStatus.failed, JobStatus.dead_letter];

/** Statuses meaning a worker currently holds the job. */
const IN_FLIGHT_STATUSES = [JobStatus.claimed, JobStatus.running];

/** Job fields returned to clients. */
const JOB_SELECT = Object.freeze({
  id: true,
  queueId: true,
  scheduledJobId: true,
  batchId: true,
  type: true,
  status: true,
  payload: true,
  priority: true,
  runAt: true,
  attempts: true,
  maxRetries: true,
  currentWorkerId: true,
  claimedAt: true,
  startedAt: true,
  completedAt: true,
  result: true,
  lastError: true,
  createdAt: true,
  updatedAt: true
});

/** Execution fields used for the "latest execution" summary (§5). */
const EXECUTION_SELECT = Object.freeze({
  id: true,
  workerId: true,
  attemptNumber: true,
  status: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
  error: true,
  result: true
});

/** Log fields returned to clients (§6). */
const LOG_SELECT = Object.freeze({
  id: true,
  jobId: true,
  executionId: true,
  level: true,
  message: true,
  timestamp: true
});

/** Scheduled-job (recurring template) fields returned to clients. */
const SCHEDULED_JOB_SELECT = Object.freeze({
  id: true,
  queueId: true,
  cronExpression: true,
  timezone: true,
  payloadTemplate: true,
  isActive: true,
  nextRunAt: true,
  lastRunAt: true,
  createdAt: true
});

/**
 * Loads a queue with its retry policy and authorizes the caller.
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue the job belongs to.
 * @param {{write: boolean}} [options={write: false}] - Writes demand project membership.
 * @returns {Promise<object>} The queue, including `retryPolicy` and `isPaused`.
 * @throws {ApiError} 404 when invisible, 403 when a write lacks project membership.
 */
async function loadAuthorizedQueue(userId, queueId, { write = false } = {}) {
  const queue = await prisma.queue.findUnique({
    where: { id: queueId },
    select: {
      id: true,
      projectId: true,
      priority: true,
      isPaused: true,
      retryPolicy: { select: { maxRetries: true } }
    }
  });

  if (!queue) {
    throw ApiError.notFound('Queue not found');
  }

  if (write) {
    await projectService.assertProjectMembership(userId, queue.projectId);
  } else {
    await projectService.getProjectWithAccess(userId, queue.projectId);
  }

  return queue;
}

/**
 * Computes the first firing of a cron expression.
 *
 * @param {string} cronExpression - Standard 5-field cron expression.
 * @param {string} timezone - IANA timezone, e.g. `Asia/Kolkata`.
 * @param {Date} [from=new Date()] - Point to compute the next run from.
 * @returns {Date} The next firing.
 * @throws {ApiError} 400 when the expression or timezone is unusable.
 */
function computeNextRunAt(cronExpression, timezone, from = new Date()) {
  try {
    return CronExpressionParser.parse(cronExpression, { currentDate: from, tz: timezone }).next().toDate();
  } catch (err) {
    throw ApiError.badRequest('Invalid cron expression', [
      { field: 'cronExpression', message: err.message }
    ]);
  }
}

/**
 * Fields shared by every job row this module inserts.
 *
 * @param {object} queue - Queue loaded by {@link loadAuthorizedQueue}.
 * @param {object} input - Request body.
 * @returns {object} Base `data` for `prisma.job.create`.
 */
function baseJobData(queue, input) {
  return {
    queueId: queue.id,
    payload: input.payload ?? {},
    // Fall back to the queue's own priority, then to the retry policy's ceiling,
    // so a job always carries the numbers the claim query and §9 need.
    priority: input.priority ?? queue.priority,
    maxRetries: input.maxRetries ?? queue.retryPolicy?.maxRetries ?? 3
  };
}

/**
 * Per-type creation logic. Each handler receives the authorized queue and the
 * request body, and returns `{ kind, record }` — `kind` is `job` for the four
 * types that insert a `jobs` row, and `scheduledJob` for recurring templates.
 */
const JOB_TYPE_HANDLERS = {
  /** Runnable now. */
  async [JobType.immediate](queue, input) {
    const record = await prisma.job.create({
      data: { ...baseJobData(queue, input), type: JobType.immediate, status: JobStatus.queued, runAt: new Date() },
      select: JOB_SELECT
    });
    return { kind: 'job', record };
  },

  /** Queued now, but not claimable until `run_at` (the claim query filters on it). */
  async [JobType.delayed](queue, input) {
    const record = await prisma.job.create({
      data: {
        ...baseJobData(queue, input),
        type: JobType.delayed,
        status: JobStatus.queued,
        runAt: new Date(Date.now() + input.delayMs)
      },
      select: JOB_SELECT
    });
    return { kind: 'job', record };
  },

  /**
   * Parked in `scheduled` until its time arrives; the scheduler sweep promotes
   * it to `queued` once `run_at <= now()` (index `(status, run_at)`, §1).
   */
  async [JobType.scheduled](queue, input) {
    const record = await prisma.job.create({
      data: {
        ...baseJobData(queue, input),
        type: JobType.scheduled,
        status: JobStatus.scheduled,
        runAt: new Date(input.runAt)
      },
      select: JOB_SELECT
    });
    return { kind: 'job', record };
  },

  /**
   * Deliberately inserts no `jobs` row: a recurring definition is a template.
   * Each firing inserts its own job referencing this row (§1, §12).
   */
  async [JobType.recurring](queue, input) {
    const timezone = input.timezone || 'UTC';
    const nextRunAt = computeNextRunAt(input.cronExpression, timezone);

    const record = await prisma.scheduledJob.create({
      data: {
        queueId: queue.id,
        cronExpression: input.cronExpression,
        timezone,
        payloadTemplate: input.payload ?? {},
        isActive: true,
        nextRunAt
      },
      select: SCHEDULED_JOB_SELECT
    });

    return { kind: 'scheduledJob', record };
  },

  /** Joins an existing batch, or opens a new one, then queues the job. */
  async [JobType.batch](queue, input) {
    const batch = await resolveBatch(queue.id, input);

    const record = await prisma.job.create({
      data: {
        ...baseJobData(queue, input),
        type: JobType.batch,
        status: JobStatus.queued,
        runAt: new Date(),
        batchId: batch.id
      },
      select: JOB_SELECT
    });

    return { kind: 'job', record };
  }
};

/**
 * Finds the batch a job should join, creating one when no id was supplied.
 *
 * @param {string} queueId - Queue the batch belongs to.
 * @param {{batchId?: string, batchName?: string}} input - Request body.
 * @returns {Promise<{id: string}>} The batch to attach the job to.
 * @throws {ApiError} 404 when `batchId` is unknown or belongs to another queue.
 */
async function resolveBatch(queueId, { batchId, batchName }) {
  if (!batchId) {
    return prisma.batch.create({
      data: { queueId, name: batchName || `batch-${new Date().toISOString()}` },
      select: { id: true }
    });
  }

  const batch = await prisma.batch.findFirst({ where: { id: batchId, queueId }, select: { id: true } });

  if (!batch) {
    throw ApiError.notFound('Batch not found in this queue');
  }

  return batch;
}

/**
 * Creates a job of any of the five types (§5).
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} queueId - Queue to enqueue into.
 * @param {object} input - Request body, already shape-validated.
 * @returns {Promise<{kind: string, record: object}>} What was created — a job,
 *   or a scheduled-job template for `recurring`.
 * @throws {ApiError} 403/404 from authorization, 409 when the queue is paused.
 */
async function createJob(userId, queueId, input) {
  const queue = await loadAuthorizedQueue(userId, queueId, { write: true });

  if (queue.isPaused) {
    throw ApiError.conflict('Queue is paused; resume it before enqueuing jobs');
  }

  return JOB_TYPE_HANDLERS[input.type](queue, input);
}

/**
 * Builds the Prisma `where` clause shared by both list endpoints.
 *
 * The visibility term is what keeps the cross-queue explorer safe: it restricts
 * results to queues whose project the caller belongs to, directly or through
 * the owning organization.
 *
 * @param {string} userId - The requesting user.
 * @param {object} filters - `status`, `type`, `queueId`, `projectId`, `from`, `to`.
 * @returns {object} A `where` clause for `prisma.job`.
 */
function buildJobFilter(userId, { status, type, queueId, projectId, from, to }) {
  const visibleToUser = {
    OR: [
      { members: { some: { userId } } },
      { organization: { members: { some: { userId } } } }
    ]
  };

  const where = {
    queue: {
      ...(projectId ? { projectId } : {}),
      project: visibleToUser
    }
  };

  if (queueId) where.queueId = queueId;
  if (status) where.status = status;
  if (type) where.type = type;

  if (from || to) {
    where.createdAt = {
      ...(from ? { gte: new Date(from) } : {}),
      ...(to ? { lte: new Date(to) } : {})
    };
  }

  return where;
}

/**
 * Lists jobs across every queue the caller can see — `GET /api/jobs` (§5).
 *
 * @param {string} userId - The requesting user.
 * @param {object} filters - Query filters; see {@link buildJobFilter}.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{jobs: object[], total: number}>} Page of jobs and total count.
 */
async function listJobs(userId, filters, { skip, take, orderBy }) {
  const where = buildJobFilter(userId, filters);

  // Polled every 5s by the job explorer (§0), so a recycled pooled connection
  // must not surface as a 500.
  const [jobs, total] = await withRetry(
    () =>
      Promise.all([
        prisma.job.findMany({ where, select: JOB_SELECT, skip, take, orderBy }),
        prisma.job.count({ where })
      ]),
    { label: 'listJobs' }
  );

  return { jobs, total };
}

/**
 * Lists one queue's jobs — `GET /api/queues/:queueId/jobs` (§5).
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue to list.
 * @param {object} filters - `status`, `type`, `from`, `to`.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{jobs: object[], total: number}>} Page of jobs and total count.
 */
async function listJobsForQueue(userId, queueId, filters, options) {
  await loadAuthorizedQueue(userId, queueId);
  return listJobs(userId, { ...filters, queueId }, options);
}

/**
 * Loads a job and authorizes the caller against its project.
 *
 * @param {string} userId - The requesting user.
 * @param {string} jobId - Job being accessed.
 * @param {{write: boolean}} [options={write: false}] - Writes demand project membership.
 * @returns {Promise<object>} The job row.
 * @throws {ApiError} 404 when invisible, 403 when a write lacks project membership.
 */
async function loadAuthorizedJob(userId, jobId, { write = false } = {}) {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: { ...JOB_SELECT, queue: { select: { projectId: true } } }
  });

  if (!job) {
    throw ApiError.notFound('Job not found');
  }

  if (write) {
    await projectService.assertProjectMembership(userId, job.queue.projectId);
  } else {
    await projectService.getProjectWithAccess(userId, job.queue.projectId);
  }

  const { queue, ...rest } = job;
  return rest;
}

/**
 * Reads one job with its most recent execution — `GET /api/jobs/:id` (§5).
 *
 * @param {string} userId - The requesting user.
 * @param {string} jobId - Job to read.
 * @returns {Promise<object>} The job plus `latestExecution` (null when never run).
 */
async function getJobById(userId, jobId) {
  const job = await loadAuthorizedJob(userId, jobId);

  const [latestExecution] = await prisma.jobExecution.findMany({
    where: { jobId },
    select: EXECUTION_SELECT,
    orderBy: { attemptNumber: 'desc' },
    take: 1
  });

  return { ...job, latestExecution: latestExecution ?? null };
}

/**
 * Lists a job's attempts — `GET /api/jobs/:id/executions` (§6).
 *
 * Filtered by `job_id`, which is indexed (§1), and ordered newest attempt first
 * by default.
 *
 * @param {string} userId - The requesting user.
 * @param {string} jobId - Job whose history is being read.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{executions: object[], total: number}>} Page of attempts and total count.
 */
async function listExecutions(userId, jobId, { skip, take, orderBy }) {
  await loadAuthorizedJob(userId, jobId);

  const where = { jobId };

  const [executions, total] = await Promise.all([
    prisma.jobExecution.findMany({ where, select: EXECUTION_SELECT, skip, take, orderBy }),
    prisma.jobExecution.count({ where })
  ]);

  return { executions, total };
}

/**
 * Lists a job's log lines — `GET /api/jobs/:id/logs` (§6).
 *
 * Supports `?executionId=` and `?level=`; ordered newest first by default.
 *
 * @param {string} userId - The requesting user.
 * @param {string} jobId - Job whose logs are being read.
 * @param {{executionId?: string, level?: string}} filters - Optional narrowing.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{logs: object[], total: number}>} Page of log lines and total count.
 */
async function listLogs(userId, jobId, { executionId, level }, { skip, take, orderBy }) {
  await loadAuthorizedJob(userId, jobId);

  const where = {
    jobId,
    ...(executionId ? { executionId } : {}),
    ...(level ? { level } : {})
  };

  const [logs, total] = await Promise.all([
    prisma.jobLog.findMany({ where, select: LOG_SELECT, skip, take, orderBy }),
    prisma.jobLog.count({ where })
  ]);

  return { logs, total };
}

/**
 * Requeues a failed or dead-lettered job — `POST /api/jobs/:id/retry` (§5).
 *
 * Attempts reset to 0 so the §9 policy starts from the beginning, any
 * dead-letter entry is cleared, and the manual action is written to `job_logs`.
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} jobId - Job to retry.
 * @returns {Promise<object>} The requeued job.
 * @throws {ApiError} 409 unless the job is `failed` or `dead_letter`.
 */
async function retryJob(userId, jobId) {
  const job = await loadAuthorizedJob(userId, jobId, { write: true });

  if (!RETRYABLE_STATUSES.includes(job.status)) {
    throw ApiError.conflict(`Only failed or dead-lettered jobs can be retried; this job is ${job.status}`);
  }

  return prisma.$transaction(async (tx) => {
    const requeued = await tx.job.update({
      where: { id: jobId },
      data: {
        status: JobStatus.queued,
        attempts: 0,
        runAt: new Date(),
        currentWorkerId: null,
        claimedAt: null,
        startedAt: null,
        completedAt: null,
        lastError: null
      },
      select: JOB_SELECT
    });

    // The job is no longer dead: drop its DLQ entry so §8 listings stay honest.
    await tx.deadLetterQueue.deleteMany({ where: { jobId } });

    await tx.jobLog.create({
      data: { jobId, level: 'info', message: `Manually retried by user ${userId}` }
    });

    return requeued;
  });
}

/**
 * Cancels a job that has not started — `POST /api/jobs/:id/cancel` (§5).
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} jobId - Job to cancel.
 * @returns {Promise<object>} The cancelled job.
 * @throws {ApiError} 409 unless the job is `queued` or `scheduled`.
 */
async function cancelJob(userId, jobId) {
  const job = await loadAuthorizedJob(userId, jobId, { write: true });

  if (!CANCELLABLE_STATUSES.includes(job.status)) {
    throw ApiError.conflict(`Only queued or scheduled jobs can be cancelled; this job is ${job.status}`);
  }

  return prisma.$transaction(async (tx) => {
    const cancelled = await tx.job.update({
      where: { id: jobId },
      data: { status: JobStatus.cancelled },
      select: JOB_SELECT
    });

    await tx.jobLog.create({
      data: { jobId, level: 'info', message: `Cancelled by user ${userId}` }
    });

    return cancelled;
  });
}

/**
 * Deletes a job — `DELETE /api/jobs/:id` (§5). Executions and logs cascade (§1).
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} jobId - Job to delete.
 * @returns {Promise<void>} Resolves once deleted.
 * @throws {ApiError} 409 while a worker still holds the job.
 */
async function deleteJob(userId, jobId) {
  const job = await loadAuthorizedJob(userId, jobId, { write: true });

  if (IN_FLIGHT_STATUSES.includes(job.status)) {
    throw ApiError.conflict(`Cannot delete a job a worker is running; cancel or wait for it to finish`);
  }

  await prisma.job.delete({ where: { id: jobId } });
}

module.exports = {
  createJob,
  listJobs,
  listJobsForQueue,
  getJobById,
  listExecutions,
  listLogs,
  retryJob,
  cancelJob,
  deleteJob,
  computeNextRunAt,
  JOB_SELECT,
  CANCELLABLE_STATUSES,
  RETRYABLE_STATUSES
};
