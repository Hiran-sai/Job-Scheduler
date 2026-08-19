'use strict';

/**
 * Validation chains for the organization routes — api-contract.md §3.
 */

const { body, param } = require('express-validator');

/** `POST /api/organizations` — `{ name }`. */
const createOrganizationValidator = [
  body('name').trim().notEmpty().withMessage('name is required').isLength({ max: 120 })
];

/** Any route carrying `:orgId`. */
const orgIdParamValidator = [param('orgId').isUUID().withMessage('orgId must be a UUID')];

module.exports = { createOrganizationValidator, orgIdParamValidator };
