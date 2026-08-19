'use strict';

/**
 * express-validator result handling.
 *
 * Validator chains live in `src/validators/`; this middleware runs last in a
 * route's chain and converts any collected errors into the contract's
 * VALIDATION_ERROR envelope (api-contract.md §0) with field-level details.
 *
 * @example
 * router.post('/login', loginValidator, validate, authController.login);
 */

const { validationResult } = require('express-validator');
const ApiError = require('../utils/ApiError');

/**
 * Maps one express-validator error to the contract's detail shape.
 *
 * @param {object} error - A validator error record.
 * @returns {{field: string, message: string}} Detail entry for the envelope.
 */
function toDetail(error) {
  // `path` is the field name for field-level errors; grouped errors
  // (alternative/oneOf) have no path and are reported against the whole body.
  return { field: error.path || error.param || '_error', message: error.msg };
}

/**
 * Rejects the request when any validator in the chain failed.
 *
 * @param {import('express').Request} req - Incoming request.
 * @param {import('express').Response} _res - Unused.
 * @param {import('express').NextFunction} next - Continues the chain.
 * @returns {void}
 * @throws {ApiError} 400 VALIDATION_ERROR listing every failing field.
 */
function validate(req, _res, next) {
  const result = validationResult(req);

  if (!result.isEmpty()) {
    throw ApiError.badRequest('Validation failed', result.array().map(toDetail));
  }

  next();
}

module.exports = validate;
module.exports.validate = validate;
