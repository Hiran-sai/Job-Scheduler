'use strict';

/**
 * Rate limiters.
 *
 * Both limiters answer with the contract's RATE_LIMITED envelope and 429
 * (api-contract.md §0, §10) instead of express-rate-limit's plain-text body.
 *
 * - `authLimiter` — strict, for `/api/auth/register` and `/api/auth/login`.
 *   Applied per route, never globally: 100 requests / 15 min is a brute-force
 *   guard, far too tight for dashboard polling (5s per list view, §0).
 * - `apiLimiter` — lenient blanket limit for the rest of `/api`.
 */

const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const { error } = require('../utils/apiResponse');

/** Auth window: 15 minutes. */
const AUTH_WINDOW_MS = 15 * 60 * 1000;
/** Requests allowed per IP inside that window. */
const AUTH_MAX_REQUESTS = 100;

/**
 * Builds a limiter that reports rejections in the contract's error envelope.
 *
 * @param {object} options - Limiter options.
 * @param {number} options.windowMs - Length of the rolling window.
 * @param {number} options.limit - Requests allowed per IP per window.
 * @param {string} options.message - Message for the 429 body.
 * @param {boolean} [options.disabled=false] - Skip counting entirely (used in tests).
 * @returns {import('express').RequestHandler} The configured limiter.
 */
function createRateLimiter({ windowMs, limit, message, disabled = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => disabled,
    handler: (_req, res) => {
      res.status(429).json(error('RATE_LIMITED', message));
    }
  });
}

/** Brute-force guard for the credential endpoints. Mount per route. */
const authLimiter = createRateLimiter({
  windowMs: AUTH_WINDOW_MS,
  limit: AUTH_MAX_REQUESTS,
  message: 'Too many authentication attempts, please retry later.',
  disabled: env.isTest
});

/** Blanket limit for everything under `/api`, sized by RATE_LIMIT_* env vars. */
const apiLimiter = createRateLimiter({
  windowMs: env.rateLimit.windowMs,
  limit: env.rateLimit.max,
  message: 'Too many requests, please retry later.',
  disabled: env.isTest
});

module.exports = { authLimiter, apiLimiter, createRateLimiter };
