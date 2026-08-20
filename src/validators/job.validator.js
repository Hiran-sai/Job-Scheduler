'use strict';

/**
 * Validation chains for the job routes — api-contract.md §5.
 *
 * The create chain is type-aware: each type requires different fields, so the
 * per-type rules run conditionally and reject fields that belong to another
 * type rather than silently ignoring them.
 */

const { body, param, query } = require('express-validator');

/** Job types from the `JobType` enum (§1, §5). */
const JOB_TYPES = ['immediate', 'delayed', 'scheduled', 'recurring', 'batch'];

/** Job statuses from the `JobStatus` enum, for filtering. */
const JOB_STATUSES = [
  'queued',
  'scheduled',
  'claimed',
  'running',
  'completed',
  'failed',
  'retrying',
  'dead_letter',
  'cancelled'
];

/**
 * Builds a rule that only applies to one job type.
 *
 * @param {string} field - Body field the rule guards.
 * @param {string} type - Job type the field belongs to.
 * @returns {import('express-validator').ValidationChain} A chain requiring the field for that type.
 */
function requiredForType(field, type) {
  return body(field).if(body('type').equals(type)).exists().withMessage(`${field} is required for ${type} jobs`);
}

/** `POST /api/queues/:queueId/jobs` — one endpoint, five shapes. */
const createJobValidator = [
  param('queueId').isUUID().withMessage('queueId must be a UUID'),
  body('type').isIn(JOB_TYPES).withMessage(`type must be one of: ${JOB_TYPES.join(', ')}`),
  body('payload').optional().isObject().withMessage('payload must be an object'),
  body('priority').optional().isInt({ min: 0, max: 100 }).toInt(),
  body('maxRetries').optional().isInt({ min: 0, max: 100 }).toInt(),

  // delayed
  requiredForType('delayMs', 'delayed'),
  body('delayMs')
    .if(body('type').equals('delayed'))
    .isInt({ min: 0 })
    .withMessage('delayMs must be a non-negative integer')
    .toInt(),

  // scheduled
  requiredForType('runAt', 'scheduled'),
  body('runAt')
    .if(body('type').equals('scheduled'))
    .isISO8601()
    .withMessage('runAt must be an ISO 8601 timestamp')
    .custom((value) => {
      if (new Date(value).getTime() <= Date.now()) {
        throw new Error('runAt must be in the future');
      }
      return true;
    }),

  // recurring
  requiredForType('cronExpression', 'recurring'),
  body('cronExpression')
    .if(body('type').equals('recurring'))
    .isString()
    .trim()
    .notEmpty()
    .withMessage('cronExpression is required for recurring jobs'),
  body('timezone').optional().isString().trim().notEmpty(),

  // batch
  body('batchId').optional().isUUID().withMessage('batchId must be a UUID'),
  body('batchName').optional().isString().trim().isLength({ max: 120 })
];

/** Shared filter rules for both list endpoints (§0 pagination/filtering). */
const listJobsValidator = [
  query('status').optional().isIn(JOB_STATUSES).withMessage(`status must be one of: ${JOB_STATUSES.join(', ')}`),
  query('type').optional().isIn(JOB_TYPES).withMessage(`type must be one of: ${JOB_TYPES.join(', ')}`),
  query('queueId').optional().isUUID().withMessage('queueId must be a UUID'),
  query('projectId').optional().isUUID().withMessage('projectId must be a UUID'),
  query('from').optional().isISO8601().withMessage('from must be an ISO 8601 timestamp'),
  query('to').optional().isISO8601().withMessage('to must be an ISO 8601 timestamp')
];

/** `GET /api/queues/:queueId/jobs`. */
const listQueueJobsValidator = [
  param('queueId').isUUID().withMessage('queueId must be a UUID'),
  ...listJobsValidator
];

/** Any route carrying a job `:id`. */
const jobIdParamValidator = [param('id').isUUID().withMessage('id must be a UUID')];

/** Log levels from the `LogLevel` enum (§1). */
const LOG_LEVELS = ['info', 'warn', 'error'];

/** `GET /api/jobs/:id/executions`. */
const listExecutionsValidator = [...jobIdParamValidator];

/** `GET /api/jobs/:id/logs` — `?executionId=&level=` (§6). */
const listLogsValidator = [
  ...jobIdParamValidator,
  query('executionId').optional().isUUID().withMessage('executionId must be a UUID'),
  query('level').optional().isIn(LOG_LEVELS).withMessage(`level must be one of: ${LOG_LEVELS.join(', ')}`)
];

module.exports = {
  createJobValidator,
  listJobsValidator,
  listQueueJobsValidator,
  listExecutionsValidator,
  listLogsValidator,
  jobIdParamValidator,
  JOB_TYPES,
  JOB_STATUSES,
  LOG_LEVELS
};
