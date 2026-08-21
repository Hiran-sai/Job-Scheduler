'use strict';

/**
 * Validation chains for the auth routes — api-contract.md §2.
 * Each chain is followed by `validate.middleware` in the router.
 */

const { body } = require('express-validator');

/** Minimum password length accepted at registration. */
const MIN_PASSWORD_LENGTH = 8;

/** `POST /api/auth/register` — `{ name, email, password }`. */
const registerValidator = [
  body('name').trim().notEmpty().withMessage('name is required').isLength({ max: 100 }),
  body('email')
    .trim()
    .isEmail()
    .withMessage('must be a valid email address')
    // Keep gmail dots: two addresses that differ only by dots are different accounts here.
    .normalizeEmail({ gmail_remove_dots: false }),
  body('password')
    .isString()
    .isLength({ min: MIN_PASSWORD_LENGTH })
    .withMessage(`password must be at least ${MIN_PASSWORD_LENGTH} characters`)
];

/** `POST /api/auth/login` — `{ email, password }`. */
const loginValidator = [
  body('email')
    .trim()
    .isEmail()
    .withMessage('must be a valid email address')
    .normalizeEmail({ gmail_remove_dots: false }),
  body('password').isString().notEmpty().withMessage('password is required')
];

module.exports = { registerValidator, loginValidator, MIN_PASSWORD_LENGTH };
