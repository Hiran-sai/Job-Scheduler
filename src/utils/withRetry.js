'use strict';

/**
 * Retry wrapper for transient database failures.
 *
 * Serverless Postgres (Neon here) recycles idle pooled connections, so a query
 * can fail with a dropped connection through no fault of the request. Those are
 * safe to retry; nothing else is. A validation error, a missing row or a unique
 * violation is retried zero times and rethrown immediately — retrying them
 * would turn a fast 404 into a slow 404, and could double-apply a write.
 *
 * Use on read paths the frontend polls (api-contract.md §0 polls list views
 * every 5s), not on writes: this wrapper cannot know whether a write landed
 * before the connection dropped.
 */

const logger = require('../config/logger');

/** Backoff before each retry; two retries total. */
const DEFAULT_DELAYS_MS = [100, 300];

/**
 * Prisma error codes that mean "the connection went away", not "your query was
 * wrong": P1017 = server closed the connection, P2024 = timed out claiming a
 * connection from the pool.
 */
const TRANSIENT_PRISMA_CODES = new Set(['P1017', 'P2024']);

/** Socket/Postgres level signals for the same thing. */
const TRANSIENT_PATTERN = /ECONNRESET|ConnectionReset|57P01|Server has closed the connection/i;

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
 * Decides whether an error is a transient connection failure.
 *
 * @param {*} err - The thrown value.
 * @returns {boolean} True only for connection-level failures worth retrying.
 */
function isTransientConnectionError(err) {
  if (!err) {
    return false;
  }

  if (TRANSIENT_PRISMA_CODES.has(err.code) || err.code === 'ECONNRESET' || err.code === '57P01') {
    return true;
  }

  // Prisma wraps the socket error, so the signal often survives only in the text.
  return typeof err.message === 'string' && TRANSIENT_PATTERN.test(err.message);
}

/**
 * Runs a query, retrying only transient connection failures.
 *
 * @param {() => Promise<*>} operation - The query to run; called again on retry.
 * @param {object} [options] - Retry options.
 * @param {number[]} [options.delaysMs] - Backoff per retry; length sets the retry count.
 * @param {string} [options.label] - Name used in the warning log line.
 * @returns {Promise<*>} Whatever `operation` resolves to.
 * @throws {*} The original error, once retries are exhausted or it is not transient.
 */
async function withRetry(operation, { delaysMs = DEFAULT_DELAYS_MS, label = 'query' } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      const canRetry = attempt < delaysMs.length && isTransientConnectionError(err);

      if (!canRetry) {
        throw err;
      }

      logger.warn('transient database error, retrying', {
        label,
        attempt: attempt + 1,
        retryInMs: delaysMs[attempt],
        code: err.code,
        error: err.message
      });

      await delay(delaysMs[attempt]);
    }
  }
}

module.exports = withRetry;
module.exports.withRetry = withRetry;
module.exports.isTransientConnectionError = isTransientConnectionError;
module.exports.DEFAULT_DELAYS_MS = DEFAULT_DELAYS_MS;
