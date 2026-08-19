'use strict';

/**
 * API process entry point: validates the environment, connects to Postgres,
 * starts the HTTP listener and shuts everything down cleanly on SIGINT/SIGTERM.
 */

const app = require('./app');
const env = require('./config/env');
const logger = require('./config/logger');
const { connectDatabase, disconnectDatabase } = require('./config/db');

/** Signals that should trigger a graceful shutdown. */
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'];

/**
 * Stops accepting connections, then releases the database pool.
 *
 * @param {import('http').Server} server - The running HTTP server.
 * @param {string} reason - What triggered the shutdown, for the log line.
 * @returns {Promise<void>} Resolves once the process is ready to exit.
 */
async function shutdown(server, reason) {
  logger.info('shutting down', { reason });

  await new Promise((resolve) => server.close(resolve));
  await disconnectDatabase();

  logger.info('shutdown complete');
}

/**
 * Boots the API process.
 *
 * @returns {Promise<import('http').Server>} The listening HTTP server.
 */
async function start() {
  await connectDatabase();

  const server = app.listen(env.port, () => {
    logger.info('api listening', { port: env.port, environment: env.nodeEnv });
  });

  SHUTDOWN_SIGNALS.forEach((signal) => {
    process.once(signal, () => {
      shutdown(server, signal)
        .then(() => process.exit(0))
        .catch((err) => {
          logger.error('graceful shutdown failed', { error: err.message });
          process.exit(1);
        });
    });
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', { reason: String(reason) });
  });

  return server;
}

start().catch((err) => {
  logger.error('failed to start api', { error: err.message, stack: err.stack });
  process.exit(1);
});
