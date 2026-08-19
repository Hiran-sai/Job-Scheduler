'use strict';

/**
 * Validation chains for the queue routes — api-contract.md §4.
 *
 * These only check shape; who may create or change a queue is decided in
 * `queue.service.js`, so the rule holds regardless of the route taken.
 */

const { body, param } = require('express-validator');

/** Retry strategies from the `RetryStrategy` enum (§1, §9). */
const RETRY_STRATEGIES = ['fixed', 'linear', 'exponential'];

/** Queue fields a PATCH may change. */
const UPDATABLE_FIELDS = ['name', 'priority', 'concurrencyLimit', 'retryPolicy'];

/**
 * Builds the retry-policy chain, optional at create time and inside a PATCH.
 *
 * @param {string} prefix - Body path of the policy object.
 * @returns {import('express-validator').ValidationChain[]} The chain.
 */
function retryPolicyRules(prefix) {
  return [
    body(prefix).optional().isObject().withMessage('retryPolicy must be an object'),
    body(`${prefix}.strategy`)
      .optional()
      .isIn(RETRY_STRATEGIES)
      .withMessage(`strategy must be one of: ${RETRY_STRATEGIES.join(', ')}`),
    body(`${prefix}.maxRetries`).optional().isInt({ min: 0, max: 100 }).toInt(),
    body(`${prefix}.baseDelayMs`).optional().isInt({ min: 0 }).toInt(),
    body(`${prefix}.maxDelayMs`).optional().isInt({ min: 0 }).toInt()
  ];
}

/** `POST /api/projects/:projectId/queues`. */
const createQueueValidator = [
  param('projectId').isUUID().withMessage('projectId must be a UUID'),
  body('name').trim().notEmpty().withMessage('name is required').isLength({ max: 120 }),
  body('priority').optional().isInt({ min: 0, max: 100 }).withMessage('priority must be 0-100').toInt(),
  body('concurrencyLimit')
    .optional()
    .isInt({ min: 1, max: 1000 })
    .withMessage('concurrencyLimit must be at least 1')
    .toInt(),
  ...retryPolicyRules('retryPolicy')
];

/** Any route carrying a queue `:id`. */
const queueIdParamValidator = [param('id').isUUID().withMessage('id must be a UUID')];

/** Any route carrying `:projectId`. */
const projectIdParamValidator = [param('projectId').isUUID().withMessage('projectId must be a UUID')];

/** `PATCH /api/queues/:id` — at least one updatable field. */
const updateQueueValidator = [
  ...queueIdParamValidator,
  body('name').optional().trim().notEmpty().withMessage('name cannot be empty').isLength({ max: 120 }),
  body('priority').optional().isInt({ min: 0, max: 100 }).toInt(),
  body('concurrencyLimit').optional().isInt({ min: 1, max: 1000 }).toInt(),
  ...retryPolicyRules('retryPolicy'),
  body().custom((payload) => {
    if (!UPDATABLE_FIELDS.some((field) => payload[field] !== undefined)) {
      throw new Error(`provide at least one of: ${UPDATABLE_FIELDS.join(', ')}`);
    }
    return true;
  })
];

module.exports = {
  createQueueValidator,
  updateQueueValidator,
  queueIdParamValidator,
  projectIdParamValidator,
  RETRY_STRATEGIES,
  UPDATABLE_FIELDS
};
