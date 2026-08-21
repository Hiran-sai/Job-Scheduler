'use strict';

/**
 * Validation chains for the read-only worker routes — api-contract.md §7.
 */

const { param, query } = require('express-validator');

/** Worker statuses from the `WorkerStatus` enum (§1). */
const WORKER_STATUSES = ['idle', 'busy', 'offline'];

/** `GET /api/workers` — optional narrowing by queue, project or status. */
const listWorkersValidator = [
  query('queueId').optional().isUUID().withMessage('queueId must be a UUID'),
  query('projectId').optional().isUUID().withMessage('projectId must be a UUID'),
  query('status')
    .optional()
    .isIn(WORKER_STATUSES)
    .withMessage(`status must be one of: ${WORKER_STATUSES.join(', ')}`)
];

/** `GET /api/workers/:id`. */
const workerIdParamValidator = [param('id').isUUID().withMessage('id must be a UUID')];

module.exports = { listWorkersValidator, workerIdParamValidator, WORKER_STATUSES };
