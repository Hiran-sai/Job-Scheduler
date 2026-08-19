'use strict';

/**
 * Worker process entry point (skeleton).
 *
 * Responsibilities once implemented (api-contract.md §7 and §9):
 *   1. register with the API (`POST /api/workers/register`),
 *   2. poll `POST /api/internal/claim` for claimable jobs,
 *   3. execute the job handler and record a `job_executions` row,
 *   4. apply the retry policy, or move the job to the dead-letter queue,
 *   5. send heartbeats, and release claimed work on shutdown.
 *
 * This phase only wires the process lifecycle: env validation, the poll and
 * heartbeat timers, and graceful shutdown. The loop bodies are intentionally
 * empty.
 */

const env = require('../src/config/env');
const { disconnectDatabase } = require('../src/config/db');
const logger = require('./workerLogger');

/** Timers to clear on shutdown. */
const timers = [];

/** Flips to false on SIGINT/SIGTERM so in-flight loops stop starting new work. */
let running = true;

/**
 * One poll tick: claims and runs at most `WORKER_CONCURRENCY` jobs.
 *
 * @returns {Promise<void>} Resolves when the tick is finished.
 */
async function pollOnce() {
  if (!running) {
    return;
  }
  // TODO(jobs): POST /api/internal/claim, then execute the returned job.
}

/**
 * One heartbeat tick: reports liveness and current load to the API.
 *
 * @returns {Promise<void>} Resolves when the heartbeat is sent.
 */
async function sendHeartbeat() {
  if (!running) {
    return;
  }
  // TODO(workers): POST /api/workers/:id/heartbeat with status, cpuLoad, memoryMb.
}

/**
 * Runs a tick and logs — never throws, so one failure cannot kill the interval.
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
 * Stops the timers, releases claimed-but-unstarted work and closes the pool.
 *
 * @param {string} reason - What triggered the shutdown.
 * @returns {Promise<void>} Resolves once the process is ready to exit.
 */
async function shutdown(reason) {
  running = false;
  timers.forEach(clearInterval);
  logger.info('worker shutting down', { reason });

  // TODO(workers): POST /api/workers/:id/shutdown to requeue claimed jobs.

  await disconnectDatabase();
  logger.info('worker shutdown complete');
}

/**
 * Boots the worker process.
 *
 * @returns {Promise<void>} Resolves once the timers are armed.
 */
async function start() {
  logger.info('worker starting', {
    pollIntervalMs: env.worker.pollIntervalMs,
    heartbeatIntervalMs: env.worker.heartbeatIntervalMs,
    concurrency: env.worker.concurrency
  });

  // TODO(workers): POST /api/workers/register and keep the returned workerId/token.

  timers.push(setInterval(() => safeTick('poll', pollOnce), env.worker.pollIntervalMs));
  timers.push(setInterval(() => safeTick('heartbeat', sendHeartbeat), env.worker.heartbeatIntervalMs));

  ['SIGINT', 'SIGTERM'].forEach((signal) => {
    process.once(signal, () => {
      shutdown(signal)
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    });
  });
}

start().catch((err) => {
  logger.error('failed to start worker', { error: err.message, stack: err.stack });
  process.exit(1);
});
