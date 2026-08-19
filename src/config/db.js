'use strict';

/**
 * Prisma client singleton — the only place a `PrismaClient` is constructed.
 *
 * Every module must `require` this file rather than build its own client: each
 * instance opens its own connection pool, and a pooled Postgres (Neon here)
 * will start refusing connections long before the process notices.
 *
 * The instance is cached on `globalThis` so repeated module loads — jest test
 * files, nodemon reloads — reuse one client instead of stacking pools.
 */

const { PrismaClient } = require('@prisma/client');
const env = require('./env');
const logger = require('./logger');

/** Symbol key for the cached client; a symbol avoids colliding with anything else on globalThis. */
const PRISMA_SINGLETON = Symbol.for('jobScheduler.prisma');

/**
 * Builds the client, wiring Prisma's log events into winston.
 *
 * @returns {import('@prisma/client').PrismaClient} A configured client.
 */
function createPrismaClient() {
  const client = new PrismaClient({
    log: env.isProduction
      ? [{ emit: 'event', level: 'error' }]
      : [
          { emit: 'event', level: 'query' },
          { emit: 'event', level: 'warn' },
          { emit: 'event', level: 'error' }
        ]
  });

  client.$on('error', (event) => logger.error('prisma error', { error: event.message }));

  if (!env.isProduction) {
    client.$on('warn', (event) => logger.warn('prisma warning', { error: event.message }));
    client.$on('query', (event) => {
      logger.debug('prisma query', { query: event.query, durationMs: event.duration });
    });
  }

  return client;
}

const prisma = globalThis[PRISMA_SINGLETON] || createPrismaClient();

if (!env.isProduction) {
  globalThis[PRISMA_SINGLETON] = prisma;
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
