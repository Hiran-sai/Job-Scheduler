'use strict';

/**
 * Central error middleware — the single place that turns a thrown error into
 * an HTTP response, per api-contract.md §0 and §10.
 *
 * Controllers throw `ApiError` instances (usually via `asyncHandler`); anything
 * else that reaches here is treated as an unexpected failure and reported as
 * 500 INTERNAL_ERROR with the details kept out of the response body.
 */

const ApiError = require('../utils/ApiError');
const { error } = require('../utils/apiResponse');
const logger = require('../config/logger');
const env = require('../config/env');

/**
 * Normalizes any thrown value into an ApiError.
 *
 * @param {*} err - The value passed to `next()`.
 * @returns {ApiError} An error safe to serialize.
 */
function toApiError(err) {
  if (err instanceof ApiError) {
    return err;
  }

  // express.json() rejects malformed bodies with a SyntaxError carrying a status.
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return ApiError.badRequest('Malformed JSON in request body');
  }

  const apiError = ApiError.internal(err && err.message ? err.message : 'Internal server error');
  apiError.isOperational = false;
  apiError.cause = err;
  return apiError;
}

/**
 * Express error-handling middleware. Must be registered last, and must keep
 * all four parameters for Express to recognize it as an error handler.
 *
 * @param {*} err - The thrown value.
 * @param {import('express').Request} req - Incoming request.
 * @param {import('express').Response} res - Outgoing response.
 * @param {import('express').NextFunction} _next - Unused, required by Express.
 * @returns {void}
 */
function errorHandler(err, req, res, _next) {
  const apiError = toApiError(err);

  const logPayload = {
    method: req.method,
    path: req.originalUrl,
    statusCode: apiError.statusCode,
    code: apiError.code,
    requestId: req.id
  };

  if (apiError.statusCode >= 500) {
    logger.error(apiError.message, { ...logPayload, stack: (apiError.cause || apiError).stack });
  } else {
    logger.warn(apiError.message, logPayload);
  }

  // Never leak internals of an unexpected failure to the client.
  const message = apiError.isOperational || !env.isProduction ? apiError.message : 'Internal server error';

  res.status(apiError.statusCode).json(error(apiError.code, message, apiError.details));
}

module.exports = errorHandler;
