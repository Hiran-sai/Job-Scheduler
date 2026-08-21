'use strict';

/**
 * Validation chains for the project routes — api-contract.md §3.
 */

const { body, param } = require('express-validator');

/** Fields a PATCH may change. */
const UPDATABLE_FIELDS = ['name', 'description'];

/** `POST /api/organizations/:orgId/projects` — `{ name, description? }`. */
const createProjectValidator = [
  param('orgId').isUUID().withMessage('orgId must be a UUID'),
  body('name').trim().notEmpty().withMessage('name is required').isLength({ max: 120 }),
  body('description').optional({ values: 'null' }).isString().isLength({ max: 1000 }).trim()
];

/** Any route carrying `:id` for a project. */
const projectIdParamValidator = [param('id').isUUID().withMessage('id must be a UUID')];

/** `PATCH /api/projects/:id` — at least one updatable field. */
const updateProjectValidator = [
  ...projectIdParamValidator,
  body('name').optional().trim().notEmpty().withMessage('name cannot be empty').isLength({ max: 120 }),
  body('description').optional({ values: 'null' }).isString().isLength({ max: 1000 }).trim(),
  body().custom((payload) => {
    if (!UPDATABLE_FIELDS.some((field) => payload[field] !== undefined)) {
      throw new Error(`provide at least one of: ${UPDATABLE_FIELDS.join(', ')}`);
    }
    return true;
  })
];

module.exports = {
  createProjectValidator,
  updateProjectValidator,
  projectIdParamValidator,
  UPDATABLE_FIELDS
};
