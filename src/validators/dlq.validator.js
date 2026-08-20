'use strict';

/**
 * Validation chains for the dead letter queue routes — api-contract.md §8.
 */

const { param } = require('express-validator');

/** `GET /api/queues/:queueId/dlq`. */
const listDlqValidator = [param('queueId').isUUID().withMessage('queueId must be a UUID')];

/** `POST /api/dlq/:jobId/requeue`. */
const requeueValidator = [param('jobId').isUUID().withMessage('jobId must be a UUID')];

module.exports = { listDlqValidator, requeueValidator };
