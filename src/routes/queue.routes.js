'use strict';

/**
 * Queue routes addressed by queue id — api-contract.md §4.
 * Mounted at `/api/queues`. The project-scoped create/list pair lives in
 * `project.routes.js`, where its path belongs.
 */

const express = require('express');

const queueController = require('../controllers/queue.controller');
const jobController = require('../controllers/job.controller');
const dlqController = require('../controllers/dlq.controller');
const { updateQueueValidator, queueIdParamValidator } = require('../validators/queue.validator');
const { createJobValidator, listQueueJobsValidator } = require('../validators/job.validator');
const { listDlqValidator } = require('../validators/dlq.validator');
const validate = require('../middlewares/validate.middleware');
const authenticate = require('../middlewares/auth.middleware');

const router = express.Router();

router.use(authenticate);

router.get('/:id', queueIdParamValidator, validate, queueController.getById);
router.patch('/:id', updateQueueValidator, validate, queueController.update);
router.delete('/:id', queueIdParamValidator, validate, queueController.remove);

router.post('/:id/pause', queueIdParamValidator, validate, queueController.pause);
router.post('/:id/resume', queueIdParamValidator, validate, queueController.resume);

router.get('/:id/stats', queueIdParamValidator, validate, queueController.stats);

// Jobs live under their queue (§5); job-id routes are in job.routes.js.
router.post('/:queueId/jobs', createJobValidator, validate, jobController.create);
router.get('/:queueId/jobs', listQueueJobsValidator, validate, jobController.listByQueue);

// Dead letter queue (§8); the requeue route is in dlq.routes.js.
router.get('/:queueId/dlq', listDlqValidator, validate, dlqController.list);

module.exports = router;
