'use strict';

/**
 * Job routes addressed by job id, plus the cross-queue explorer — §5.
 * Mounted at `/api/jobs`. The queue-scoped create/list pair lives in
 * `queue.routes.js`, where its path belongs.
 */

const express = require('express');

const jobController = require('../controllers/job.controller');
const {
  listJobsValidator,
  listExecutionsValidator,
  listLogsValidator,
  jobIdParamValidator
} = require('../validators/job.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.get('/', listJobsValidator, validate, jobController.list);
router.get('/:id', jobIdParamValidator, validate, jobController.getById);

// Executions and logs (§6).
router.get('/:id/executions', listExecutionsValidator, validate, jobController.listExecutions);
router.get('/:id/logs', listLogsValidator, validate, jobController.listLogs);
router.delete('/:id', jobIdParamValidator, validate, jobController.remove);

router.post('/:id/retry', jobIdParamValidator, validate, jobController.retry);
router.post('/:id/cancel', jobIdParamValidator, validate, jobController.cancel);

module.exports = router;
