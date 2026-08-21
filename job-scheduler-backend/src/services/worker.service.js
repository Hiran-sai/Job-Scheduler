'use strict';

/**
 * Worker read model — api-contract.md §7.
 *
 * Display only. The worker process writes its own `workers`, `worker_queues`
 * and `worker_heartbeats` rows directly through Prisma (see `worker/worker.js`);
 * nothing here is on the claim path.
 *
 * Visibility follows the rest of the app: a worker is shown to a user when it
 * serves at least one queue in a project that user can see. A worker that has
 * registered no `worker_queues` rows is therefore invisible — see the README.
 */

const prisma = require('../config/db');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');
const withRetry = require('../utils/withRetry');

/** A worker is treated as stale once it misses this many heartbeats. */
const STALE_HEARTBEAT_MULTIPLIER = 3;

/** Worker fields returned to clients. */
const WORKER_SELECT = Object.freeze({
  id: true,
  hostname: true,
  pid: true,
  status: true,
  currentJobId: true,
  startedAt: true,
  lastHeartbeatAt: true,
  workerQueues: {
    select: { queue: { select: { id: true, name: true, projectId: true } } }
  }
});

/**
 * Restricts results to workers serving queues the user can see.
 *
 * @param {string} userId - The requesting user.
 * @param {{queueId?: string, projectId?: string, status?: string}} filters - Optional narrowing.
 * @returns {object} A `where` clause for `prisma.worker`.
 */
function buildWorkerFilter(userId, { queueId, projectId, status }) {
  const visibleProject = {
    OR: [{ members: { some: { userId } } }, { organization: { members: { some: { userId } } } }]
  };

  const where = {
    workerQueues: {
      some: {
        ...(queueId ? { queueId } : {}),
        queue: {
          ...(projectId ? { projectId } : {}),
          project: visibleProject
        }
      }
    }
  };

  if (status) {
    where.status = status;
  }

  return where;
}

/**
 * Adds display-only fields the schema does not store.
 *
 * `isStale` matters because a worker killed with SIGKILL never gets to write
 * `offline`: its row keeps whatever status it last had, and only the heartbeat
 * age reveals that nobody is home.
 *
 * @param {object} worker - A worker row with its queue links.
 * @returns {object} The row flattened for the client.
 */
function present(worker) {
  const { workerQueues, ...rest } = worker;
  const staleAfterMs = env.worker.heartbeatIntervalMs * STALE_HEARTBEAT_MULTIPLIER;
  const heartbeatAgeMs = Date.now() - new Date(worker.lastHeartbeatAt).getTime();

  return {
    ...rest,
    heartbeatAgeMs,
    isStale: worker.status !== 'offline' && heartbeatAgeMs > staleAfterMs,
    queues: workerQueues.map(({ queue }) => queue)
  };
}

/**
 * Lists workers — `GET /api/workers` (§7).
 *
 * @param {string} userId - The requesting user.
 * @param {object} filters - `queueId`, `projectId`, `status`.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{workers: object[], total: number}>} Page of workers and total count.
 */
async function listWorkers(userId, filters, { skip, take, orderBy }) {
  const where = buildWorkerFilter(userId, filters);

  // Polled every 5s by the workers dashboard (§0).
  const [workers, total] = await withRetry(
    () =>
      Promise.all([
        prisma.worker.findMany({ where, select: WORKER_SELECT, skip, take, orderBy }),
        prisma.worker.count({ where })
      ]),
    { label: 'listWorkers' }
  );

  return { workers: workers.map(present), total };
}

/**
 * Reads one worker with its recent heartbeat history — `GET /api/workers/:id` (§7).
 *
 * @param {string} userId - The requesting user.
 * @param {string} workerId - Worker to read.
 * @param {number} [heartbeatLimit=20] - How many heartbeat rows to include.
 * @returns {Promise<object>} The worker, its queues and recent heartbeats.
 * @throws {ApiError} 404 when the worker does not exist or serves no visible queue.
 */
async function getWorkerById(userId, workerId, heartbeatLimit = 20) {
  const where = { ...buildWorkerFilter(userId, {}), id: workerId };

  const worker = await prisma.worker.findFirst({ where, select: WORKER_SELECT });

  if (!worker) {
    throw ApiError.notFound('Worker not found');
  }

  const heartbeats = await prisma.workerHeartbeat.findMany({
    where: { workerId },
    select: { id: true, timestamp: true, cpuLoad: true, memoryMb: true },
    orderBy: { timestamp: 'desc' },
    take: heartbeatLimit
  });

  return { ...present(worker), heartbeats };
}

module.exports = { listWorkers, getWorkerById, WORKER_SELECT, STALE_HEARTBEAT_MULTIPLIER };
