'use strict';

/**
 * JWT authentication — api-contract.md §2.
 *
 * Expects `Authorization: Bearer <token>` with the payload
 * `{ sub: userId, email, iat, exp }`, and attaches `req.user = { id, email }`
 * for downstream handlers. Every failure mode answers 401 UNAUTHORIZED; the
 * message says what is wrong with the token, never whether the account exists.
 */

const jwt = require('jsonwebtoken');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');

/**
 * Extracts the bearer token from the Authorization header.
 *
 * @param {import('express').Request} req - Incoming request.
 * @returns {string|null} The token, or null when the header is absent or malformed.
 */
function readBearerToken(req) {
  const header = req.get('authorization');
  if (!header) {
    return null;
  }

  const [scheme, token] = header.split(' ');
  if (!token || scheme.toLowerCase() !== 'bearer') {
    return null;
  }

  return token.trim() || null;
}

/**
 * Turns a jsonwebtoken verification failure into a 401 ApiError.
 *
 * @param {Error} err - The error thrown by `jwt.verify`.
 * @returns {ApiError} The 401 to throw.
 */
function toAuthError(err) {
  if (err.name === 'TokenExpiredError') {
    return ApiError.unauthorized('Token expired');
  }
  return ApiError.unauthorized('Invalid token');
}

/**
 * Verifies the bearer token and populates `req.user`.
 *
 * @param {import('express').Request} req - Incoming request.
 * @param {import('express').Response} _res - Unused.
 * @param {import('express').NextFunction} next - Continues the chain.
 * @returns {void}
 * @throws {ApiError} 401 when the token is missing, malformed, expired or forged.
 */
function authenticate(req, _res, next) {
  const token = readBearerToken(req);

  if (!token) {
    throw ApiError.unauthorized('Authentication required');
  }

  let payload;
  try {
    payload = jwt.verify(token, env.jwt.secret);
  } catch (err) {
    throw toAuthError(err);
  }

  if (!payload.sub) {
    throw ApiError.unauthorized('Invalid token');
  }

  req.user = { id: payload.sub, email: payload.email };
  next();
}

module.exports = authenticate;
module.exports.authenticate = authenticate;
