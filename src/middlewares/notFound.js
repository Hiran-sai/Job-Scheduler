'use strict';

/**
 * Terminal 404 handler: any request that reaches it matched no route.
 * Converting it into an ApiError keeps unknown paths on the same error
 * envelope as everything else.
 */

const ApiError = require('../utils/ApiError');

/**
 * Rejects unmatched routes with a 404 ApiError.
 *
 * @param {import('express').Request} req - Incoming request.
 * @param {import('express').Response} _res - Unused.
 * @param {import('express').NextFunction} next - Forwards to the error middleware.
 * @returns {void}
 */
function notFound(req, _res, next) {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
}

module.exports = notFound;
