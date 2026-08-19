'use strict';

/**
 * Scheduler process entry point (skeleton).
 *
 * Responsibility once implemented (api-contract.md §12): sweep `scheduled_jobs`
 * where `next_run_at <= now()` and `is_active`, insert a `jobs` row for each
 * firing, then advance `next_run_at` with `cron-parser`.
 *
 * This phase wires the sweep timer and shutdown only; `sweepOnce` is a stub.
 */

const env = require('../src/config/env');
const { disconnectDatabase } = require('../src/config/db');
const { createWorkerLogger } = require('./workerLogger');

const logger = createWorkerLogger('scheduler');

/** Timers to clear on shutdown. */
const timers = [];

/** Flips to false on SIGINT/SIGTERM so no new sweep starts. */
let running = true;

/**
 * One sweep: materializes due recurring templates into job instances.
 *
 * @returns {Promise<void>} Resolves when the sweep is finished.
 */
async function sweepOnce() {
  if (!running) {
    return;
  }
  // TODO(scheduler): select due scheduled_jobs, insert jobs rows,
  // advance next_run_at via cron-parser using each row's timezone.
}

/**
 * Stops the timer and closes the database pool.
 *
 * @param {string} reason - What triggered the shutdown.
 * @returns {Promise<void>} Resolves once the process is ready to exit.
 */
async function shutdown(reason) {
  running = false;
  timers.forEach(clearInterval);
  logger.info('scheduler shutting down', { reason });

  await disconnectDatabase();
  logger.info('scheduler shutdown complete');
}

/**
 * Boots the scheduler process.
 *
 * @returns {Promise<void>} Resolves once the sweep timer is armed.
 */
async function start() {
  if (!env.scheduler.enabled) {
    logger.warn('scheduler disabled by SCHEDULER_ENABLED, exiting');
    return;
  }

  logger.info('scheduler starting', { sweepIntervalMs: env.scheduler.sweepIntervalMs });

  timers.push(
    setInterval(() => {
      sweepOnce().catch((err) => {
        logger.error('sweep failed', { error: err.message, stack: err.stack });
      });
    }, env.scheduler.sweepIntervalMs)
  );

  ['SIGINT', 'SIGTERM'].forEach((signal) => {
    process.once(signal, () => {
      shutdown(signal)
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    });
  });
}

start().catch((err) => {
  logger.error('failed to start scheduler', { error: err.message, stack: err.stack });
  process.exit(1);
});
