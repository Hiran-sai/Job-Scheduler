'use strict';

/**
 * Retry wrapper: retries transient connection failures, and nothing else.
 */

const withRetry = require('../src/utils/withRetry');
const { isTransientConnectionError } = require('../src/utils/withRetry');
const ApiError = require('../src/utils/ApiError');

/**
 * Builds an error with a code, like Prisma throws.
 *
 * @param {string} code - Error code.
 * @param {string} [message] - Error message.
 * @returns {Error} The error.
 */
function errorWithCode(code, message = 'boom') {
  const err = new Error(message);
  err.code = code;
  return err;
}

describe('isTransientConnectionError', () => {
  it('recognizes the Prisma connection codes', () => {
    expect(isTransientConnectionError(errorWithCode('P1017'))).toBe(true);
    expect(isTransientConnectionError(errorWithCode('P2024'))).toBe(true);
  });

  it('recognizes socket and Postgres shutdown signals', () => {
    expect(isTransientConnectionError(errorWithCode('ECONNRESET'))).toBe(true);
    expect(isTransientConnectionError(errorWithCode('57P01'))).toBe(true);
    expect(isTransientConnectionError(new Error('read ECONNRESET'))).toBe(true);
    expect(isTransientConnectionError(new Error('Server has closed the connection.'))).toBe(true);
  });

  it('does not treat query errors as transient', () => {
    expect(isTransientConnectionError(errorWithCode('P2002'))).toBe(false);
    expect(isTransientConnectionError(errorWithCode('P2025'))).toBe(false);
    expect(isTransientConnectionError(ApiError.notFound('Job not found'))).toBe(false);
    expect(isTransientConnectionError(new TypeError('undefined is not a function'))).toBe(false);
    expect(isTransientConnectionError(undefined)).toBe(false);
  });
});

describe('withRetry', () => {
  it('returns the value without retrying when the query succeeds', async () => {
    const operation = jest.fn().mockResolvedValue('ok');
    await expect(withRetry(operation)).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure and returns the eventual success', async () => {
    const operation = jest
      .fn()
      .mockRejectedValueOnce(errorWithCode('P1017', 'Server has closed the connection.'))
      .mockResolvedValue('recovered');

    await expect(withRetry(operation, { delaysMs: [1, 1] })).resolves.toBe('recovered');
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('gives up after two retries and rethrows the original error', async () => {
    const operation = jest.fn().mockRejectedValue(errorWithCode('P2024', 'pool timeout'));

    await expect(withRetry(operation, { delaysMs: [1, 1] })).rejects.toThrow('pool timeout');
    expect(operation).toHaveBeenCalledTimes(3); // initial attempt + 2 retries
  });

  it('never retries a validation error', async () => {
    const operation = jest.fn().mockRejectedValue(ApiError.badRequest('Invalid page parameter'));

    await expect(withRetry(operation, { delaysMs: [1, 1] })).rejects.toBeInstanceOf(ApiError);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('never retries a not-found or unique-violation error', async () => {
    const notFound = jest.fn().mockRejectedValue(errorWithCode('P2025', 'Record to update not found'));
    await expect(withRetry(notFound, { delaysMs: [1, 1] })).rejects.toThrow('Record to update not found');
    expect(notFound).toHaveBeenCalledTimes(1);

    const conflict = jest.fn().mockRejectedValue(errorWithCode('P2002', 'Unique constraint failed'));
    await expect(withRetry(conflict, { delaysMs: [1, 1] })).rejects.toThrow('Unique constraint failed');
    expect(conflict).toHaveBeenCalledTimes(1);
  });

  it('defaults to 100ms then 300ms of backoff', () => {
    expect(withRetry.DEFAULT_DELAYS_MS).toEqual([100, 300]);
  });
});
