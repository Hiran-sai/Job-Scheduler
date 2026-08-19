'use strict';

/**
 * Retry backoff math — api-contract.md §9.
 */

const { computeRetryDelayMs, shouldDeadLetter, planNextAttempt } = require('../worker/retryStrategy');

const policy = { strategy: 'exponential', maxRetries: 5, baseDelayMs: 1000, maxDelayMs: 60000 };

describe('computeRetryDelayMs', () => {
  it('fixed: always the base delay', () => {
    const fixed = { ...policy, strategy: 'fixed' };
    expect([1, 2, 5].map((n) => computeRetryDelayMs(n, fixed))).toEqual([1000, 1000, 1000]);
  });

  it('linear: base * attempts', () => {
    const linear = { ...policy, strategy: 'linear' };
    expect([1, 2, 3].map((n) => computeRetryDelayMs(n, linear))).toEqual([1000, 2000, 3000]);
  });

  it('exponential: base * 2^(attempts-1)', () => {
    expect([1, 2, 3, 4].map((n) => computeRetryDelayMs(n, policy))).toEqual([1000, 2000, 4000, 8000]);
  });

  it('exponential: capped at maxDelayMs', () => {
    expect(computeRetryDelayMs(10, policy)).toBe(60000);
  });
});

describe('shouldDeadLetter', () => {
  it('is false while attempts remain', () => {
    expect(shouldDeadLetter(3, 5)).toBe(false);
    expect(shouldDeadLetter(5, 5)).toBe(false);
  });

  it('is true once attempts exceed max_retries', () => {
    expect(shouldDeadLetter(6, 5)).toBe(true);
  });
});

describe('planNextAttempt', () => {
  it('schedules the next attempt in the future', () => {
    const plan = planNextAttempt(2, 5, policy);
    expect(plan.deadLetter).toBe(false);
    expect(plan.delayMs).toBe(2000);
    expect(plan.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('dead-letters once retries are exhausted', () => {
    expect(planNextAttempt(6, 5, policy)).toEqual({ deadLetter: true, delayMs: null, nextRunAt: null });
  });
});
