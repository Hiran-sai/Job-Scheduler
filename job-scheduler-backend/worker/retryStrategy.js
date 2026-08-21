'use strict';

/**
 * Retry backoff math — api-contract.md §9.
 *
 * Kept in its own module so the arithmetic can be unit-tested without a
 * database or a running worker.
 *
 * Given `attempts` (1-indexed, already incremented by the claim query):
 *   fixed        delay = baseDelayMs
 *   linear       delay = baseDelayMs * attempts
 *   exponential  delay = min(baseDelayMs * 2^(attempts-1), maxDelayMs)
 *
 * After `attempts > max_retries` the job is dead-lettered instead of retried.
 */

/** Fallback used when a queue somehow has no `retry_policies` row. */
const FALLBACK_POLICY = Object.freeze({
  strategy: 'exponential',
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 60000
});

/**
 * Computes the delay before the next attempt.
 *
 * @param {number} attempts - Attempts made so far, 1-indexed.
 * @param {object} policy - The queue's retry policy row.
 * @param {string} policy.strategy - `fixed`, `linear` or `exponential`.
 * @param {number} policy.baseDelayMs - Base delay.
 * @param {number} policy.maxDelayMs - Ceiling, applied to `exponential` per §9.
 * @returns {number} Delay in milliseconds.
 */
function computeRetryDelayMs(attempts, policy) {
  const { strategy, baseDelayMs, maxDelayMs } = { ...FALLBACK_POLICY, ...policy };

  switch (strategy) {
    case 'fixed':
      return baseDelayMs;
    case 'linear':
      return baseDelayMs * attempts;
    case 'exponential':
    default:
      return Math.min(baseDelayMs * 2 ** (attempts - 1), maxDelayMs);
  }
}

/**
 * Decides whether a failed job still has attempts left.
 *
 * @param {number} attempts - Attempts made so far, 1-indexed.
 * @param {number} maxRetries - The job's `max_retries`.
 * @returns {boolean} True when the job should go to the dead-letter queue.
 */
function shouldDeadLetter(attempts, maxRetries) {
  return attempts > maxRetries;
}

/**
 * Works out what happens to a job that just failed.
 *
 * @param {number} attempts - Attempts made so far, 1-indexed.
 * @param {number} maxRetries - The job's `max_retries`.
 * @param {object} policy - The queue's retry policy row.
 * @returns {{deadLetter: boolean, delayMs: number|null, nextRunAt: Date|null}} The decision.
 */
function planNextAttempt(attempts, maxRetries, policy) {
  if (shouldDeadLetter(attempts, maxRetries)) {
    return { deadLetter: true, delayMs: null, nextRunAt: null };
  }

  const delayMs = computeRetryDelayMs(attempts, policy);
  return { deadLetter: false, delayMs, nextRunAt: new Date(Date.now() + delayMs) };
}

module.exports = { computeRetryDelayMs, shouldDeadLetter, planNextAttempt, FALLBACK_POLICY };
