'use strict';

/**
 * Queue business logic — api-contract.md §4.
 *
 * Authorization is enforced here, not in the router or validators: every write
 * calls `projectService.assertProjectMembership`, so a queue cannot be created
 * or changed by someone without a `project_members` row, no matter which route
 * reaches this service. Reads accept organization membership as well.
 */

const { JobStatus } = require('@prisma/client');
const prisma = require('../config/db');
const ApiError = require('../utils/ApiError');
const withRetry = require('../utils/withRetry');
const projectService = require('./project.service');

/** Every job status, used to zero-fill the stats `counts` object. */
const ALL_JOB_STATUSES = Object.values(JobStatus);

/** Statuses that mean a worker currently holds the job. */
const IN_FLIGHT_STATUSES = [JobStatus.claimed, JobStatus.running];

/** Applied when a queue is created without an explicit `retryPolicy` (§9). */
const DEFAULT_RETRY_POLICY = Object.freeze({
  strategy: 'exponential',
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 60000
});

/** Retry-policy fields returned to clients. */
const RETRY_POLICY_SELECT = Object.freeze({
  strategy: true,
  maxRetries: true,
  baseDelayMs: true,
  maxDelayMs: true
});

/** Queue fields returned to clients. */
const QUEUE_SELECT = Object.freeze({
  id: true,
  projectId: true,
  name: true,
  priority: true,
  concurrencyLimit: true,
  isPaused: true,
  createdAt: true,
  updatedAt: true,
  retryPolicy: { select: RETRY_POLICY_SELECT }
});

/**
 * Loads a queue and authorizes the caller against its project.
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue being accessed.
 * @param {{write: boolean}} [options={write: false}] - Writes demand project membership.
 * @returns {Promise<object>} The queue row.
 * @throws {ApiError} 404 when the queue or its project is invisible, 403 when a
 *   write is attempted by someone who only has organization-level access.
 */
async function loadAuthorizedQueue(userId, queueId, { write = false } = {}) {
  const queue = await prisma.queue.findUnique({ where: { id: queueId }, select: QUEUE_SELECT });

  if (!queue) {
    throw ApiError.notFound('Queue not found');
  }

  if (write) {
    await projectService.assertProjectMembership(userId, queue.projectId);
  } else {
    // Throws 404 when the project (and therefore the queue) is not visible.
    await projectService.getProjectWithAccess(userId, queue.projectId);
  }

  return queue;
}

/**
 * Creates a queue together with its retry policy.
 *
 * The nested `create` is executed by Prisma as one transaction, so a queue can
 * never exist without the `retry_policies` row §9 needs to compute backoff.
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} projectId - Owning project.
 * @param {object} input - Queue input.
 * @param {string} input.name - Queue name.
 * @param {number} [input.priority] - Higher wins during claiming.
 * @param {number} [input.concurrencyLimit] - Max simultaneously running jobs.
 * @param {object} [input.retryPolicy] - Retry configuration; defaults applied when omitted.
 * @returns {Promise<object>} The created queue including its retry policy.
 * @throws {ApiError} 403/404 from the membership check, 409 on a duplicate name.
 */
async function createQueue(userId, projectId, { name, priority, concurrencyLimit, retryPolicy }) {
  await projectService.assertProjectMembership(userId, projectId);

  const existing = await prisma.queue.findFirst({ where: { projectId, name }, select: { id: true } });
  if (existing) {
    throw ApiError.conflict(`A queue named "${name}" already exists in this project`);
  }

  return prisma.queue.create({
    data: {
      projectId,
      name,
      ...(priority === undefined ? {} : { priority }),
      ...(concurrencyLimit === undefined ? {} : { concurrencyLimit }),
      retryPolicy: { create: { ...DEFAULT_RETRY_POLICY, ...retryPolicy } }
    },
    select: QUEUE_SELECT
  });
}

/**
 * Counts jobs per status for a set of queues, in one grouped query.
 *
 * @param {string[]} queueIds - Queues to summarize.
 * @returns {Promise<Map<string, object>>} queueId → zero-filled counts object.
 */
async function countJobsByStatus(queueIds) {
  const grouped = await prisma.job.groupBy({
    by: ['queueId', 'status'],
    where: { queueId: { in: queueIds } },
    _count: { _all: true }
  });

  const byQueue = new Map(
    queueIds.map((id) => [id, Object.fromEntries(ALL_JOB_STATUSES.map((status) => [status, 0]))])
  );

  grouped.forEach((row) => {
    byQueue.get(row.queueId)[row.status] = row._count._all;
  });

  return byQueue;
}

/**
 * Lists a project's queues with a per-queue job-count summary (§4).
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project to list.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{queues: object[], total: number}>} Page of queues and the total count.
 * @throws {ApiError} 404 when the project is not visible to the user.
 */
async function listQueuesForProject(userId, projectId, { skip, take, orderBy }) {
  await projectService.getProjectWithAccess(userId, projectId);

  // Polled every 5s by the queues dashboard (§0).
  const [queues, total] = await withRetry(
    () =>
      Promise.all([
        prisma.queue.findMany({ where: { projectId }, select: QUEUE_SELECT, skip, take, orderBy }),
        prisma.queue.count({ where: { projectId } })
      ]),
    { label: 'listQueuesForProject' }
  );

  if (queues.length === 0) {
    return { queues, total };
  }

  const counts = await countJobsByStatus(queues.map((queue) => queue.id));

  return { queues: queues.map((queue) => ({ ...queue, counts: counts.get(queue.id) })), total };
}

/**
 * Reads one queue.
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue to read.
 * @returns {Promise<object>} The queue including its retry policy.
 */
async function getQueueById(userId, queueId) {
  return loadAuthorizedQueue(userId, queueId);
}

/**
 * Updates a queue and, when supplied, its retry policy.
 *
 * Both writes run inside one `$transaction`: a half-applied change that moved
 * `concurrencyLimit` but not the backoff would silently alter throughput.
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} queueId - Queue to update.
 * @param {object} changes - Any of name, priority, concurrencyLimit, retryPolicy.
 * @returns {Promise<object>} The updated queue.
 */
async function updateQueue(userId, queueId, changes) {
  await loadAuthorizedQueue(userId, queueId, { write: true });

  const { retryPolicy, ...queueFields } = changes;

  return prisma.$transaction(async (tx) => {
    if (Object.keys(queueFields).length > 0) {
      await tx.queue.update({ where: { id: queueId }, data: queueFields });
    }

    if (retryPolicy) {
      // Upsert rather than update: a queue created before this field existed
      // would otherwise have no row to update.
      await tx.retryPolicy.upsert({
        where: { queueId },
        create: { queueId, ...DEFAULT_RETRY_POLICY, ...retryPolicy },
        update: retryPolicy
      });
    }

    return tx.queue.findUnique({ where: { id: queueId }, select: QUEUE_SELECT });
  });
}

/**
 * Pauses or resumes a queue — a plain `is_paused` toggle (§4).
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} queueId - Queue to toggle.
 * @param {boolean} isPaused - Target state.
 * @returns {Promise<object>} The updated queue.
 */
async function setQueuePaused(userId, queueId, isPaused) {
  await loadAuthorizedQueue(userId, queueId, { write: true });

  return prisma.queue.update({ where: { id: queueId }, data: { isPaused }, select: QUEUE_SELECT });
}

/**
 * Deletes a queue. Jobs, executions and logs cascade with it (§1).
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} queueId - Queue to delete.
 * @returns {Promise<void>} Resolves once deleted.
 */
async function deleteQueue(userId, queueId) {
  await loadAuthorizedQueue(userId, queueId, { write: true });
  await prisma.queue.delete({ where: { id: queueId } });
}

/**
 * Builds the queue stats payload — api-contract.md §4.
 *
 * `counts` comes from a single `groupBy` on job status; throughput uses two
 * date-filtered counts over `completed_at`; `avgDurationMs` averages recorded
 * execution durations; `activeWorkers` counts the distinct workers currently
 * holding a claimed or running job from this queue.
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue to summarize.
 * @returns {Promise<object>} The stats object.
 */
async function getQueueStats(userId, queueId) {
  const queue = await loadAuthorizedQueue(userId, queueId);

  const now = Date.now();
  const oneHourAgo = new Date(now - 60 * 60 * 1000);
  const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);

  // The single most-polled endpoint in the app (§0), and the widest fan-out of
  // queries per request, so it is the most exposed to a dropped connection.
  const [counts, last1h, last24h, duration, workers] = await withRetry(
    () =>
      Promise.all([
        countJobsByStatus([queueId]),
        prisma.job.count({ where: { queueId, status: JobStatus.completed, completedAt: { gte: oneHourAgo } } }),
        prisma.job.count({ where: { queueId, status: JobStatus.completed, completedAt: { gte: oneDayAgo } } }),
        prisma.jobExecution.aggregate({
          _avg: { durationMs: true },
          where: { status: 'completed', job: { queueId } }
        }),
        prisma.job.findMany({
          where: { queueId, status: { in: IN_FLIGHT_STATUSES }, currentWorkerId: { not: null } },
          distinct: ['currentWorkerId'],
          select: { currentWorkerId: true }
        })
      ]),
    { label: 'getQueueStats' }
  );

  const avgDurationMs = duration._avg.durationMs;

  return {
    queueId,
    isPaused: queue.isPaused,
    counts: counts.get(queueId),
    throughput: { last1h, last24h },
    avgDurationMs: avgDurationMs === null ? null : Math.round(avgDurationMs),
    activeWorkers: workers.length
  };
}

module.exports = {
  createQueue,
  listQueuesForProject,
  getQueueById,
  updateQueue,
  setQueuePaused,
  deleteQueue,
  getQueueStats,
  DEFAULT_RETRY_POLICY,
  QUEUE_SELECT
};
