'use strict';

/**
 * Winston logging setup.
 *
 * - Structured JSON everywhere, so logs stay machine-parseable.
 * - Console transport is pretty-printed outside production for readability.
 * - File transports split errors from the combined stream.
 *
 * Each process (api, worker, scheduler) builds its own logger through
 * {@link createServiceLogger} so the `service` field is accurate. Winston's
 * `child()` is deliberately avoided here: a parent's `defaultMeta` overwrites
 * child metadata, which would tag every worker line as `api`.
 */

const fs = require('fs');
const path = require('path');
const winston = require('winston');
const env = require('./env');

const { combine, timestamp, errors, json, colorize, printf, splat } = winston.format;

/** Human-friendly single-line format used by the dev console transport. */
const consoleFormat = printf(({ level, message, timestamp: ts, service, stack, ...rest }) => {
  const context = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
  const label = service ? `[${service}] ` : '';
  const trace = stack ? `
${stack}` : '';
  return `${ts} ${level} ${label}${message}${context}${trace}`;
});

/**
 * Builds the transports shared by every service logger.
 *
 * @param {string} logDir - Directory that receives the log files.
 * @returns {import('winston').transport[]} Console plus rotating file transports.
 */
function buildTransports(logDir) {
  // File transports do not create their directory, and `logs/` is gitignored.
  fs.mkdirSync(logDir, { recursive: true });

  return [
    new winston.transports.Console({
      format: env.isProduction
        ? combine(timestamp(), json())
        : combine(colorize({ level: true }), timestamp({ format: 'HH:mm:ss.SSS' }), consoleFormat),
      silent: env.isTest
    }),
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error',
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5
    }),
    new winston.transports.File({
      filename: path.join(logDir, 'combined.log'),
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5
    })
  ];
}

/**
 * Creates a logger tagged with the service that owns the process, so API,
 * worker and scheduler lines stay distinguishable in the shared log files.
 *
 * @param {string} service - Value for the `service` field, e.g. `worker`.
 * @param {object} [meta={}] - Extra fields attached to every line, e.g. `{ pid }`.
 * @returns {import('winston').Logger} The configured logger.
 */
function createServiceLogger(service, meta = {}) {
  return winston.createLogger({
    level: env.logging.level,
    defaultMeta: { service, ...meta },
    format: combine(errors({ stack: true }), splat(), timestamp(), json()),
    transports: buildTransports(env.logging.dir),
    exitOnError: false
  });
}

module.exports = createServiceLogger('api');
module.exports.createServiceLogger = createServiceLogger;
