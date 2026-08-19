'use strict';

/**
 * Scheduler process — api-contract.md §12.
 *
 * Runs as its OWN process (`npm run scheduler`), separate from both the API and
 * the worker. Rationale: exactly one scheduler should materialize recurring
 * templates, while workers are meant to be scaled out horizontally — folding
 * the sweep into `worker.js` would fire every template once per worker.
 *
 * Every sweep (30s by default) does two things:
 *   1. fires due `scheduled_jobs` templates — inserts a `jobs` row referencing
 *      the template, then advances `next_run_at` with cron-parser and stamps
 *      `last_run_at`;
 *   2. promotes one-off `scheduled` jobs whose `run_at` has arrived to `queued`,
 *      since the §7 claim query only reads `queued` and `retrying`.
 */

const { CronExpressionParser } = require('cron-parser');

const env = require('../src/config/env');
const prisma = require('../src/config/db');
const { disconnectDatabase } = require('../src/config/db');
const { createWorkerLogger } = require('./workerLogger');

const logger = createWorkerLogger('scheduler');

/** Timers to clear on shutdown. */
const timers = [];

/** Flips to false on SIGINT/SIGTERM so no new sweep starts. */
let running = true;

/**
 * Computes the firing after `from` for a cron expression.
 *
 * @param {string} cronExpression - Standard 5-field cron expression.
 * @param {string} timezone - IANA timezone the expression is written in.
 * @param {Date} from - Point to advance from.
 * @returns {Date} The next firing.
 */
function nextRunAfter(cronExpression, timezone, from) {
  return CronExpressionParser.parse(cronExpression, { currentDate: from, tz: timezone || 'UTC' }).next().toDate();
}

/**
 * Fires one recurring template: inserts the job instance and advances the
 * template, both in a single transaction so a crash cannot double-fire or
 * silently skip a slot.
 *
 * @param {object} template - A due `scheduled_jobs` row with its queue.
 * @returns {Promise<string>} The id of the job that was created.
 */
async function fireTemplate(template) {
  const firedAt = new Date();
  const nextRunAt = nextRunAfter(template.cronExpression, template.timezone, firedAt);

  const job = await prisma.$transaction(async (tx) => {
    const created = await tx.job.create({
      data: {
        queueId: template.queueId,
        scheduledJobId: template.id,
        type: 'recurring',
        status: 'queued',
        payload: template.payloadTemplate ?? {},
        priority: template.queue.priority,
        maxRetries: template.queue.retryPolicy?.maxRetries ?? 3,
        runAt: firedAt
      },
      select: { id: true }
    });

    await tx.scheduledJob.update({
      where: { id: template.id },
      data: { lastRunAt: firedAt, nextRunAt }
    });

    await tx.jobLog.create({
      data: {
        jobId: created.id,
        level: 'info',
        message: `Created by schedule ${template.cronExpression} (${template.timezone})`
      }
    });

    return created;
  });

  logger.info('fired recurring template', {
    scheduledJobId: template.id,
    queueId: template.queueId,
    jobId: job.id,
    cron: template.cronExpression,
    timezone: template.timezone,
    nextRunAt: nextRunAt.toISOString()
  });

  return job.id;
}

/**
 * Materializes every recurring template whose time has come.
 *
 * @returns {Promise<number>} How many jobs were created.
 */
async function fireDueTemplates() {
  const due = await prisma.scheduledJob.findMany({
    where: { isActive: true, nextRunAt: { lte: new Date() } },
    select: {
      id: true,
      queueId: true,
      cronExpression: true,
      timezone: true,
      payloadTemplate: true,
      queue: { select: { priority: true, isPaused: true, retryPolicy: { select: { maxRetries: true } } } }
    }
  });

  let created = 0;

  for (const template of due) {
    if (template.queue.isPaused) {
      // Skip without advancing: the slot fires as soon as the queue resumes.
      logger.warn('skipped template on paused queue', { scheduledJobId: template.id, queueId: template.queueId });
      continue;
    }

    try {
      await fireTemplate(template);
      created += 1;
    } catch (err) {
      // One bad cron expression must not stall the whole sweep.
      logger.error('failed to fire template', {
        scheduledJobId: template.id,
        cron: template.cronExpression,
        error: err.message
      });
    }
  }

  return created;
}

/**
 * Promotes one-off `scheduled` jobs that are now due to `queued`, making them
 * visible to the claim query (§7 reads only `queued` and `retrying`).
 *
 * @returns {Promise<number>} How many jobs were promoted.
 */
async function promoteDueScheduledJobs() {
  const { count } = await prisma.job.updateMany({
    where: { status: 'scheduled', runAt: { lte: new Date() } },
    data: { status: 'queued' }
  });

  if (count > 0) {
    logger.info('promoted scheduled jobs to queued', { count });
  }

  return count;
}

/**
 * One sweep: fire due templates, then promote due one-off scheduled jobs.
 *
 * @returns {Promise<void>} Resolves when the sweep is finished.
 */
async function sweepOnce() {
  if (!running) {
    return;
  }

  const fired = await fireDueTemplates();
  const promoted = await promoteDueScheduledJobs();

  logger.debug('sweep complete', { fired, promoted });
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

  // Sweep once at boot so a restart does not wait a full interval.
  await sweepOnce().catch((err) => logger.error('initial sweep failed', { error: err.message }));

  timers.push(
    setInterval(() => {
      sweepOnce().catch((err) => logger.error('sweep failed', { error: err.message, stack: err.stack }));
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

module.exports = { sweepOnce, fireDueTemplates, promoteDueScheduledJobs, nextRunAfter };
