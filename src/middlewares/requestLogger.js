'use strict';

/**
 * Per-request access logging.
 *
 * Assigns each request a UUID (echoed back as `X-Request-Id`) so a log line in
 * the API can be correlated with the worker log lines for the same job.
 */

const { randomUUID } = require('crypto');
const logger = require('../config/logger');

/**
 * Tags the request with an id and logs one line when the response finishes.
 *
 * @param {import('express').Request} req - Incoming request.
 * @param {import('express').Response} res - Outgoing response.
 * @param {import('express').NextFunction} next - Continues the chain.
 * @returns {void}
 */
function requestLogger(req, res, next) {
  req.id = req.get('x-request-id') || randomUUID();
  res.setHeader('X-Request-Id', req.id);

  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    logger.info('request', {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Number(durationMs.toFixed(2))
    });
  });

  next();
}

module.exports = requestLogger;
