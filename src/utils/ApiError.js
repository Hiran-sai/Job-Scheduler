'use strict';

/**
 * Application error type carrying both the HTTP status and the contract's
 * machine-readable error code (api-contract.md §0 and §10).
 *
 * Controllers and services `throw` these; the central error middleware
 * (`src/middlewares/errorHandler.js`) turns them into error envelopes.
 */

/** Contract error code → HTTP status (api-contract.md §10). */
const CODE_TO_STATUS = Object.freeze({
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500
});

class ApiError extends Error {
  /**
   * @param {number} statusCode - HTTP status to send.
   * @param {string} code - Contract error code, e.g. `NOT_FOUND`.
   * @param {string} message - Human-readable description.
   * @param {Array<{field: string, message: string}>} [details] - Field-level errors.
   */
  constructor(statusCode, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    /** Marks errors that are safe to show the client verbatim. */
    this.isOperational = true;
    Error.captureStackTrace(this, ApiError);
  }

  /**
   * Builds an ApiError from a contract code, deriving the HTTP status.
   *
   * @param {string} code - One of the keys of {@link CODE_TO_STATUS}.
   * @param {string} message - Human-readable description.
   * @param {Array<{field: string, message: string}>} [details] - Field-level errors.
   * @returns {ApiError} The error instance.
   */
  static fromCode(code, message, details) {
    return new ApiError(CODE_TO_STATUS[code] || 500, code, message, details);
  }

  /**
   * 400 — request failed validation.
   *
   * @param {string} [message='Validation failed'] - Description.
   * @param {Array<{field: string, message: string}>} [details] - Field-level errors.
   * @returns {ApiError} The error instance.
   */
  static badRequest(message = 'Validation failed', details) {
    return new ApiError(400, 'VALIDATION_ERROR', message, details);
  }

  /**
   * 401 — missing or invalid credentials.
   *
   * @param {string} [message='Authentication required'] - Description.
   * @returns {ApiError} The error instance.
   */
  static unauthorized(message = 'Authentication required') {
    return new ApiError(401, 'UNAUTHORIZED', message);
  }

  /**
   * 403 — authenticated but not permitted.
   *
   * @param {string} [message='You do not have access to this resource'] - Description.
   * @returns {ApiError} The error instance.
   */
  static forbidden(message = 'You do not have access to this resource') {
    return new ApiError(403, 'FORBIDDEN', message);
  }

  /**
   * 404 — resource does not exist.
   *
   * @param {string} [message='Resource not found'] - Description.
   * @returns {ApiError} The error instance.
   */
  static notFound(message = 'Resource not found') {
    return new ApiError(404, 'NOT_FOUND', message);
  }

  /**
   * 409 — request conflicts with current state.
   *
   * @param {string} [message='Resource conflict'] - Description.
   * @returns {ApiError} The error instance.
   */
  static conflict(message = 'Resource conflict') {
    return new ApiError(409, 'CONFLICT', message);
  }

  /**
   * 429 — too many requests.
   *
   * @param {string} [message='Too many requests'] - Description.
   * @returns {ApiError} The error instance.
   */
  static rateLimited(message = 'Too many requests') {
    return new ApiError(429, 'RATE_LIMITED', message);
  }

  /**
   * 500 — unexpected failure.
   *
   * @param {string} [message='Internal server error'] - Description.
   * @returns {ApiError} The error instance.
   */
  static internal(message = 'Internal server error') {
    return new ApiError(500, 'INTERNAL_ERROR', message);
  }
}

ApiError.CODE_TO_STATUS = CODE_TO_STATUS;

module.exports = ApiError;
