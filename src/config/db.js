'use strict';

/**
 * Prisma client singleton.
 *
 * A single instance is shared by the API, the worker and the scheduler
 * processes — creating a client per request would exhaust the Postgres
 * connection pool. Query logging is forwarded into winston in development.
 */

const { PrismaClient } = require('@prisma/client');
const env = require('./env');
const logger = require('./logger');

const prisma = new PrismaClient({
  log: env.isProduction
    ? [{ emit: 'event', level: 'error' }]
    : [
        { emit: 'event', level: 'query' },
        { emit: 'event', level: 'warn' },
        { emit: 'event', level: 'error' }
      ]
});

prisma.$on('error', (event) => logger.error('prisma error', { error: event.message }));

if (!env.isProduction) {
  prisma.$on('warn', (event) => logger.warn('prisma warning', { error: event.message }));
  prisma.$on('query', (event) => {
    logger.debug('prisma query', { query: event.query, durationMs: event.duration });
  });
}

/** Connect attempts before giving up, and the pause between them. */
const CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_DELAY_MS = 2_000;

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
 * Opens the database connection, retrying a few times before failing.
 *
 * Serverless Postgres (Neon, Supabase) suspends idle compute, so the first
 * connection after a quiet period can time out while the instance wakes.
 * Retrying turns that into a slow start instead of a crashed boot.
 *
 * @returns {Promise<void>} Resolves once connected.
 * @throws {Error} When every attempt fails.
 */
async function connectDatabase() {
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt += 1) {
    try {
      await prisma.$connect();
      logger.info('database connected', { attempt });
      return;
    } catch (err) {
      if (attempt === CONNECT_ATTEMPTS) {
        throw err;
      }
      logger.warn('database connection failed, retrying', {
        attempt,
        remaining: CONNECT_ATTEMPTS - attempt,
        error: err.message
      });
      await delay(CONNECT_RETRY_DELAY_MS);
    }
  }
}

/**
 * Closes the database connection during graceful shutdown.
 *
 * @returns {Promise<void>} Resolves once disconnected.
 */
async function disconnectDatabase() {
  await prisma.$disconnect();
  logger.info('database disconnected');
}

module.exports = prisma;
module.exports.prisma = prisma;
module.exports.connectDatabase = connectDatabase;
module.exports.disconnectDatabase = disconnectDatabase;
