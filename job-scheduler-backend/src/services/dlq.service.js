'use strict';

/**
 * Dead letter queue — api-contract.md §8.
 *
 * A `dead_letter_queue` row is written by the worker when a job exhausts its
 * retries (§9). Requeueing clears that row, resets the job to `queued` with
 * `attempts = 0`, and records the manual intervention in `job_logs`.
 */

const prisma = require('../config/db');
const ApiError = require('../utils/ApiError');
const projectService = require('./project.service');

/** Dead-letter fields returned to clients, with a summary of the dead job. */
const DLQ_SELECT = Object.freeze({
  id: true,
  jobId: true,
  queueId: true,
  reason: true,
  attemptsMade: true,
  lastError: true,
  failedAt: true,
  job: {
    select: {
      id: true,
      type: true,
      status: true,
      payload: true,
      priority: true,
      attempts: true,
      maxRetries: true,
      createdAt: true
    }
  }
});

/**
 * Loads a queue and authorizes the caller against its project.
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue being accessed.
 * @param {{write: boolean}} [options={write: false}] - Writes demand project membership.
 * @returns {Promise<{projectId: string}>} The queue's project reference.
 * @throws {ApiError} 404 when invisible, 403 when a write lacks project membership.
 */
async function authorizeQueue(userId, queueId, { write = false } = {}) {
  const queue = await prisma.queue.findUnique({ where: { id: queueId }, select: { projectId: true } });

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
 * Lists a queue's dead-lettered jobs — `GET /api/queues/:queueId/dlq` (§8).
 *
 * @param {string} userId - The requesting user.
 * @param {string} queueId - Queue to list.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{entries: object[], total: number}>} Page of entries and total count.
 */
async function listDeadLetterEntries(userId, queueId, { skip, take, orderBy }) {
  await authorizeQueue(userId, queueId);

  const [entries, total] = await Promise.all([
    prisma.deadLetterQueue.findMany({ where: { queueId }, select: DLQ_SELECT, skip, take, orderBy }),
    prisma.deadLetterQueue.count({ where: { queueId } })
  ]);

  return { entries, total };
}

/**
 * Requeues a dead-lettered job — `POST /api/dlq/:jobId/requeue` (§8).
 *
 * Resets the job to `queued` with `attempts = 0` so the §9 policy starts over,
 * removes the dead-letter row, and logs the manual action.
 *
 * @param {string} userId - The requesting user; must be a project member.
 * @param {string} jobId - Job to requeue.
 * @returns {Promise<object>} The requeued job.
 * @throws {ApiError} 404 when the job is not in the dead letter queue.
 */
async function requeueDeadLetterJob(userId, jobId) {
  const entry = await prisma.deadLetterQueue.findFirst({
    where: { jobId },
    select: { id: true, queueId: true, attemptsMade: true }
  });

  if (!entry) {
    throw ApiError.notFound('Job is not in the dead letter queue');
  }

  await authorizeQueue(userId, entry.queueId, { write: true });

  return prisma.$transaction(async (tx) => {
    const job = await tx.job.update({
      where: { id: jobId },
      data: {
        status: 'queued',
        attempts: 0,
        runAt: new Date(),
        currentWorkerId: null,
        claimedAt: null,
        startedAt: null,
        completedAt: null,
        lastError: null
      },
      select: {
        id: true,
        queueId: true,
        type: true,
        status: true,
        payload: true,
        priority: true,
        runAt: true,
        attempts: true,
        maxRetries: true,
        updatedAt: true
      }
    });

    await tx.deadLetterQueue.deleteMany({ where: { jobId } });

    await tx.jobLog.create({
      data: {
        jobId,
        level: 'info',
        message: `Requeued from dead letter queue by user ${userId} after ${entry.attemptsMade} failed attempt(s)`
      }
    });

    return job;
  });
}

module.exports = { listDeadLetterEntries, requeueDeadLetterJob, DLQ_SELECT };
