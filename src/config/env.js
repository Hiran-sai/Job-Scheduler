'use strict';

/**
 * Environment loading and validation.
 *
 * Loaded once, at the very top of the process (see `src/server.js` and
 * `worker/worker.js`). If a required variable is missing or malformed the
 * process throws immediately with a readable message, instead of failing
 * later with a confusing `undefined` deep inside Prisma or jsonwebtoken.
 */

// `quiet` suppresses dotenv's startup banner; missing vars are reported below.
require('dotenv').config({ quiet: true });

/** Variables the app cannot start without. */
const REQUIRED_VARS = ['DATABASE_URL', 'JWT_SECRET', 'PORT'];

/**
 * Collects the names of required variables that are missing or blank.
 *
 * @param {NodeJS.ProcessEnv} source - Raw environment to inspect.
 * @returns {string[]} Names of the offending variables, empty when all present.
 */
function findMissingVars(source) {
  return REQUIRED_VARS.filter((name) => {
    const value = source[name];
    return value === undefined || String(value).trim() === '';
  });
}

/**
 * Throws a single, clear startup error listing every missing variable.
 *
 * @param {NodeJS.ProcessEnv} source - Raw environment to validate.
 * @returns {void}
 * @throws {Error} When one or more required variables are missing.
 */
function assertRequiredVars(source) {
  const missing = findMissingVars(source);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill in the values before starting the server.'
    );
  }
}

/**
 * Parses a variable that must be a positive integer.
 *
 * @param {string} name - Variable name, used in the error message.
 * @param {string|undefined} rawValue - Raw string value from the environment.
 * @param {number} [fallback] - Value used when `rawValue` is undefined/blank.
 * @returns {number} The parsed integer.
 * @throws {Error} When the value is present but not a positive integer.
 */
function parseIntVar(name, rawValue, fallback) {
  if (rawValue === undefined || String(rawValue).trim() === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer, received "${rawValue}".`);
  }
  return parsed;
}

/**
 * Parses a boolean-ish variable ("true"/"1" are truthy).
 *
 * @param {string|undefined} rawValue - Raw string value from the environment.
 * @param {boolean} fallback - Value used when `rawValue` is undefined/blank.
 * @returns {boolean} The parsed flag.
 */
function parseBoolVar(rawValue, fallback) {
  if (rawValue === undefined || String(rawValue).trim() === '') {
    return fallback;
  }
  return ['true', '1', 'yes'].includes(String(rawValue).trim().toLowerCase());
}

/**
 * Parses a comma-separated variable into a trimmed list.
 *
 * @param {string|undefined} rawValue - Raw string value from the environment.
 * @returns {string[]} The parsed entries, empty when the variable is unset.
 */
function parseListVar(rawValue) {
  if (rawValue === undefined || String(rawValue).trim() === '') {
    return [];
  }
  return String(rawValue)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Builds the frozen, typed config object used across the app.
 *
 * @param {NodeJS.ProcessEnv} [source=process.env] - Raw environment to read.
 * @returns {object} Validated configuration.
 * @throws {Error} When validation fails.
 */
function loadEnv(source = process.env) {
  assertRequiredVars(source);

  const nodeEnv = source.NODE_ENV || 'development';

  return {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    port: parseIntVar('PORT', source.PORT),
    databaseUrl: source.DATABASE_URL,

    jwt: Object.freeze({
      secret: source.JWT_SECRET,
      expiresIn: source.JWT_EXPIRES_IN || '7d'
    }),

    cors: Object.freeze({
      origin: (source.CORS_ORIGIN || '*').split(',').map((value) => value.trim())
    }),

    logging: Object.freeze({
      level: source.LOG_LEVEL || (nodeEnv === 'production' ? 'info' : 'debug'),
      dir: source.LOG_DIR || 'logs'
    }),

    rateLimit: Object.freeze({
      windowMs: parseIntVar('RATE_LIMIT_WINDOW_MS', source.RATE_LIMIT_WINDOW_MS, 60_000),
      max: parseIntVar('RATE_LIMIT_MAX', source.RATE_LIMIT_MAX, 300)
    }),

    pagination: Object.freeze({
      defaultLimit: parseIntVar('PAGINATION_DEFAULT_LIMIT', source.PAGINATION_DEFAULT_LIMIT, 20),
      maxLimit: parseIntVar('PAGINATION_MAX_LIMIT', source.PAGINATION_MAX_LIMIT, 100)
    }),

    worker: Object.freeze({
      pollIntervalMs: parseIntVar('WORKER_POLL_INTERVAL_MS', source.WORKER_POLL_INTERVAL_MS, 2_000),
      heartbeatIntervalMs: parseIntVar('WORKER_HEARTBEAT_INTERVAL_MS', source.WORKER_HEARTBEAT_INTERVAL_MS, 5_000),
      concurrency: parseIntVar('WORKER_CONCURRENCY', source.WORKER_CONCURRENCY, 5),
      shutdownTimeoutMs: parseIntVar('WORKER_SHUTDOWN_TIMEOUT_MS', source.WORKER_SHUTDOWN_TIMEOUT_MS, 10_000),
      // Empty list means "listen to every queue in the database".
      queueIds: parseListVar(source.WORKER_QUEUE_IDS)
    }),

    scheduler: Object.freeze({
      sweepIntervalMs: parseIntVar('SCHEDULER_SWEEP_INTERVAL_MS', source.SCHEDULER_SWEEP_INTERVAL_MS, 30_000),
      enabled: parseBoolVar(source.SCHEDULER_ENABLED, true)
    })
  };
}

const env = loadEnv();
env.loadEnv = loadEnv;

module.exports = Object.freeze(env);
